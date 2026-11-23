import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
import { isTbankPaymentProvider } from "@/lib/payments/config";
import { tbankInit } from "@/lib/payments/tbank/client";
import { isTbankConfigured } from "@/lib/payments/tbank/config";
import { nextTbankAttempt } from "@/lib/payments/tbank/order-id";
import {
  isReusableTbankCheckout,
  isTbankProviderPaymentId,
} from "@/lib/payments/tbank/payment-id";
import type { ReceiptContact } from "@/lib/payments/tbank/receipt";

export type StartTbankCheckoutResult =
  | { ok: true; paymentUrl: string }
  | { ok: false; error: string };

export async function startTbankCheckout(params: {
  paymentId: string;
  registrationId: string;
  trainingTitle: string;
  amountCents: number;
  receiptContact: ReceiptContact;
}): Promise<StartTbankCheckoutResult> {
  if (!isTbankPaymentProvider() || !isTbankConfigured()) {
    return { ok: false, error: "Онлайн-оплата не настроена" };
  }
  const rows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, params.paymentId))
    .limit(1);
  const payment = rows[0];
  if (!payment || payment.status === "succeeded") {
    return { ok: false, error: "Платёж недоступен" };
  }
  const meta = { ...(payment.metadata ?? {}) };
  const savedUrl =
    typeof meta.tbankPaymentUrl === "string" ? meta.tbankPaymentUrl : undefined;
  if (
    payment.status === "pending" &&
    isTbankProviderPaymentId(payment.externalId) &&
    isReusableTbankCheckout(meta, savedUrl) &&
    savedUrl
  ) {
    return { ok: true, paymentUrl: savedUrl };
  }

  const attempt = nextTbankAttempt(meta);
  const reservedMeta: Record<string, unknown> = {
    ...meta,
    tbankAttempt: attempt,
  };
  delete reservedMeta.tbankPaymentUrl;
  delete reservedMeta.tbankLastInitError;
  // Резервируем номер попытки до Init: при ошибке API следующий клик не шлёт тот же OrderId.
  await db
    .update(payments)
    .set({
      provider: "tbank",
      metadata: reservedMeta,
      updatedAt: new Date(),
    })
    .where(eq(payments.id, payment.id));

  const init = await tbankInit({
    paymentId: payment.id,
    attempt,
    amountCents: params.amountCents,
    description: `Оплата тренировки: ${params.trainingTitle}`,
    registrationId: params.registrationId,
    receiptContact: params.receiptContact,
    itemName: params.trainingTitle,
  });
  if (!init.ok) {
    await db
      .update(payments)
      .set({
        metadata: {
          ...reservedMeta,
          tbankLastInitError: init.error,
        },
        updatedAt: new Date(),
      })
      .where(eq(payments.id, payment.id));
    return { ok: false, error: init.error };
  }

  await db
    .update(payments)
    .set({
      status: "pending",
      provider: "tbank",
      externalId: init.paymentId,
      metadata: {
        ...meta,
        tbankPaymentUrl: init.paymentUrl,
        tbankAttempt: attempt,
        tbankOrderId: init.orderId,
        tbankStatus: init.status,
        receiptEmail: params.receiptContact.email,
        receiptPhone: params.receiptContact.phone,
      },
      updatedAt: new Date(),
    })
    .where(eq(payments.id, payment.id));

  return { ok: true, paymentUrl: init.paymentUrl };
}
