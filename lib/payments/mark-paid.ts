import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  payments,
  registrations,
  serviceOrders,
  trainingSessions,
} from "@/lib/db/schema";
import {
  ensurePayment,
  getPaymentByRegistrationId,
} from "@/lib/payments/checkout";
import {
  getPaymentProviderId,
  isTbankPaymentProvider,
} from "@/lib/payments/config";
import { confirmPaymentSucceeded } from "@/lib/payments/confirm-payment";
import { resetPaymentForRetry } from "@/lib/payments/reset-payment";
import { closeStaleTbankCheckouts } from "@/lib/payments/tbank/stale-checkout";
import {
  applyTrainingCheckoutChoice,
  BUNDLED_EQUIPMENT_MESSAGE,
  isEquipmentOrderLinkedToTrainingPayment,
} from "@/lib/payments/training-equipment-checkout";

/** Наличные или перевод тренеру — «Оплачено» в админке. */
export type OnsitePaymentMethod = "cash" | "bank_transfer";

export async function markRegistrationPaid(params: {
  registrationId: string;
  source: "admin_onsite" | "admin_mock";
  actorUserId: string;
  /** Для `admin_onsite`; mock-подтверждение считается онлайн-оплатой. */
  method?: OnsitePaymentMethod;
}) {
  const rows = await db
    .select({
      registration: registrations,
      session: trainingSessions,
    })
    .from(registrations)
    .innerJoin(
      trainingSessions,
      eq(registrations.trainingSessionId, trainingSessions.id),
    )
    .where(eq(registrations.id, params.registrationId))
    .limit(1);
  const row = rows[0];
  if (!row) {
    return { ok: false as const, error: "Запись не найдена" };
  }
  const { registration, session } = row;
  if (
    registration.status === "active" &&
    registration.paymentState === "paid"
  ) {
    return { ok: true as const, already: true as const };
  }
  if (registration.status !== "active" || registration.paymentState !== "due") {
    return { ok: false as const, error: "Запись недоступна для оплаты" };
  }
  if (session.priceCents <= 0) {
    return { ok: false as const, error: "Бесплатная запись" };
  }

  let payment = await getPaymentByRegistrationId(registration.id);
  if (!payment) {
    const provider = getPaymentProviderId();
    const id = crypto.randomUUID();
    await db.insert(payments).values({
      id,
      userId: registration.userId,
      registrationId: registration.id,
      kind: "training",
      amountCents: session.priceCents,
      currency: session.currency,
      status: "pending",
      provider,
      externalId: isTbankPaymentProvider()
        ? null
        : `${provider}_${id.slice(0, 8)}`,
      metadata: { source: params.source },
    });
    payment = await getPaymentByRegistrationId(registration.id);
  }
  if (!payment) {
    return { ok: false as const, error: "Не удалось создать платёж" };
  }
  if (payment.status !== "pending") {
    // Запись ждёт оплаты, а платёж остался от возврата или переноса.
    payment = await resetPaymentForRetry(db, payment, {
      amountCents: session.priceCents,
      currency: session.currency,
    });
  }

  if (params.source === "admin_onsite") {
    const stripped = await applyTrainingCheckoutChoice({
      registrationId: registration.id,
      userId: registration.userId,
      withEquipment: false,
    });
    if (!stripped.ok) {
      return { ok: false as const, error: stripped.error };
    }
    await closeStaleTbankCheckouts(stripped.paymentId);
    payment = await getPaymentByRegistrationId(registration.id);
    if (!payment) {
      return { ok: false as const, error: "Не удалось создать платёж" };
    }
  }

  const result = await confirmPaymentSucceeded({
    paymentId: payment.id,
    provider: payment.provider,
    externalId: payment.externalId ?? undefined,
    webhookDeliveryId: `${params.source}-${params.actorUserId}-${Date.now()}`,
    webhookPayload: { source: params.source, userId: params.actorUserId },
    source: params.source,
    actorUserId: params.actorUserId,
    method:
      params.source === "admin_onsite" ? (params.method ?? "cash") : "online",
  });
  if (!result.ok) {
    return { ok: false as const, error: result.error };
  }
  return { ok: true as const, already: false as const };
}

/** Наличные или перевод по уже созданному заказу услуги. */
export async function markServiceOrderPaid(params: {
  orderId: string;
  method: OnsitePaymentMethod;
  actorUserId: string;
  now?: Date;
}) {
  const rows = await db
    .select()
    .from(serviceOrders)
    .where(eq(serviceOrders.id, params.orderId))
    .limit(1);
  const order = rows[0];
  if (!order) return { ok: false as const, error: "Заказ не найден" };
  if (order.status === "active") {
    return { ok: true as const, already: true as const };
  }
  if (order.status !== "pending") {
    return { ok: false as const, error: "Заказ недоступен для оплаты" };
  }
  if (await isEquipmentOrderLinkedToTrainingPayment(order.id)) {
    return { ok: false as const, error: BUNDLED_EQUIPMENT_MESSAGE };
  }
  const ensured = await ensurePayment({
    kind: order.kind,
    serviceOrderId: order.id,
    userId: order.userId,
    amountCents: order.amountCents,
    currency: order.currency,
  });
  if (!ensured.ok) return ensured;
  const result = await confirmPaymentSucceeded({
    paymentId: ensured.payment.id,
    provider: ensured.payment.provider,
    externalId: ensured.payment.externalId ?? undefined,
    webhookDeliveryId: `admin_onsite-${params.actorUserId}-${Date.now()}`,
    webhookPayload: { source: "admin_onsite", userId: params.actorUserId },
    source: "admin_onsite",
    actorUserId: params.actorUserId,
    method: params.method,
    now: params.now,
  });
  if (!result.ok) return { ok: false as const, error: result.error };
  return { ok: true as const, already: false as const };
}
