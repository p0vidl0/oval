import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  payments,
  paymentWebhookDeliveries,
  registrations,
  serviceOrders,
  trainingSessions,
} from "@/lib/db/schema";
import {
  paymentPurpose,
  paymentPurposeForOrder,
  serviceRefundReceiptItemName,
} from "@/lib/payments/purpose";
import {
  cancelTbankPaymentCapture,
  type RefundCaptureOptions,
} from "@/lib/payments/refund-with-provider";
import { isTbankProviderPaymentId } from "@/lib/payments/tbank/payment-id";
import { buildTbankReceipt } from "@/lib/payments/tbank/receipt";

function receiptContact(metadata: Record<string, unknown> | null | undefined) {
  return {
    email:
      typeof metadata?.receiptEmail === "string"
        ? metadata.receiptEmail
        : undefined,
    phone:
      typeof metadata?.receiptPhone === "string"
        ? metadata.receiptPhone
        : undefined,
  };
}

export async function buildServiceRefundReceipt(
  paymentId: string,
  amountCents: number,
): Promise<Record<string, unknown> | null> {
  const rows = await db
    .select({
      payment: payments,
      order: serviceOrders,
      session: trainingSessions,
    })
    .from(payments)
    .innerJoin(serviceOrders, eq(payments.serviceOrderId, serviceOrders.id))
    .leftJoin(
      trainingSessions,
      eq(serviceOrders.trainingSessionId, trainingSessions.id),
    )
    .where(eq(payments.id, paymentId))
    .limit(1);
  const row = rows[0];
  if (!row?.order) return null;
  const itemName = serviceRefundReceiptItemName(
    paymentPurposeForOrder({
      order: row.order,
      session: row.session,
    }).receiptItemName,
  );
  return buildTbankReceipt({
    itemName,
    amountCents,
    contact: receiptContact(row.payment.metadata),
  });
}

export async function buildTrainingRefundReceipt(
  paymentId: string,
  amountCents: number,
): Promise<Record<string, unknown> | null> {
  const rows = await db
    .select({
      payment: payments,
      registration: registrations,
      session: trainingSessions,
    })
    .from(payments)
    .innerJoin(registrations, eq(payments.registrationId, registrations.id))
    .innerJoin(
      trainingSessions,
      eq(registrations.trainingSessionId, trainingSessions.id),
    )
    .where(eq(payments.id, paymentId))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const withEquipment = row.payment.metadata?.withEquipment === true;
  const itemName = serviceRefundReceiptItemName(
    paymentPurpose({
      kind: "training",
      registrationId: row.registration.id,
      session: row.session,
      withEquipment,
    }).receiptItemName,
  );
  return buildTbankReceipt({
    itemName,
    amountCents,
    contact: receiptContact(row.payment.metadata),
  });
}

/**
 * Банк уже списал деньги, а заказ услуги оплатить нельзя — Cancel с чеком и запись в БД.
 * Идемпотентно: повторный вызов при уже отменённом платеже — ok.
 */
export async function reverseOrphanServiceCapture(params: {
  paymentId: string;
  reason: string;
  now?: Date;
  webhookDeliveryId?: string;
  provider?: string;
  webhookPayload?: Record<string, unknown>;
  cancelOptions?: RefundCaptureOptions;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const now = params.now ?? new Date();
  const payRows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, params.paymentId))
    .limit(1);
  const payment = payRows[0];
  if (!payment) return { ok: false, error: "Payment not found" };
  if (payment.status === "cancelled") return { ok: true };
  if (payment.status === "succeeded") {
    return { ok: false, error: "Payment already succeeded" };
  }
  if (!payment.serviceOrderId || payment.kind === "training") {
    return { ok: false, error: "Not a service payment" };
  }

  const receipt =
    params.cancelOptions?.receipt ??
    (await buildServiceRefundReceipt(payment.id, payment.amountCents));
  const bank = await cancelTbankPaymentCapture(payment.id, {
    amountCents: payment.amountCents,
    receipt: receipt ?? undefined,
    allowPending: true,
  });
  if (!bank.ok) return bank;

  await db
    .update(payments)
    .set({
      status: "cancelled",
      refundedAmountCents: payment.amountCents,
      metadata: {
        ...(payment.metadata ?? {}),
        autoRefundReason: params.reason,
        autoRefundedAt: now.toISOString(),
        tbankStatus: "REFUNDED",
      },
      updatedAt: now,
    })
    .where(eq(payments.id, payment.id));

  if (params.webhookDeliveryId && params.provider) {
    const deliveryKey = `${params.provider}:${params.webhookDeliveryId}`;
    try {
      await db.insert(paymentWebhookDeliveries).values({
        id: deliveryKey,
        provider: params.provider,
        paymentId: payment.id,
        payload: params.webhookPayload ?? {},
      });
    } catch {
      // доставка уже учтена
    }
  }

  return { ok: true };
}

/**
 * Банк уже списал деньги, а запись тренировки оплатить нельзя — Cancel с чеком.
 * Идемпотентно: повторный вызов при уже отменённом платеже — ok.
 */
export async function reverseOrphanTrainingCapture(params: {
  paymentId: string;
  reason: string;
  now?: Date;
  webhookDeliveryId?: string;
  provider?: string;
  webhookPayload?: Record<string, unknown>;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const now = params.now ?? new Date();
  const payRows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, params.paymentId))
    .limit(1);
  const payment = payRows[0];
  if (!payment) return { ok: false, error: "Payment not found" };
  if (payment.status === "cancelled") return { ok: true };
  if (payment.status === "succeeded") {
    return { ok: false, error: "Payment already succeeded" };
  }
  if (payment.kind !== "training" || !payment.registrationId) {
    return { ok: false, error: "Not a training payment" };
  }
  if (
    payment.provider === "tbank" &&
    payment.method === "online" &&
    !isTbankProviderPaymentId(payment.externalId)
  ) {
    return { ok: false, error: "Нет платежа банка для возврата" };
  }

  const receipt = await buildTrainingRefundReceipt(
    payment.id,
    payment.amountCents,
  );
  const bank = await cancelTbankPaymentCapture(payment.id, {
    amountCents: payment.amountCents,
    receipt: receipt ?? undefined,
    allowPending: true,
  });
  if (!bank.ok) return bank;

  await db
    .update(payments)
    .set({
      status: "cancelled",
      refundedAmountCents: payment.amountCents,
      metadata: {
        ...(payment.metadata ?? {}),
        autoRefundReason: params.reason,
        autoRefundedAt: now.toISOString(),
        tbankStatus: "REFUNDED",
      },
      updatedAt: now,
    })
    .where(eq(payments.id, payment.id));

  if (params.webhookDeliveryId && params.provider) {
    const deliveryKey = `${params.provider}:${params.webhookDeliveryId}`;
    try {
      await db.insert(paymentWebhookDeliveries).values({
        id: deliveryKey,
        provider: params.provider,
        paymentId: payment.id,
        payload: params.webhookPayload ?? {},
      });
    } catch {
      // доставка уже учтена
    }
  }

  return { ok: true };
}
