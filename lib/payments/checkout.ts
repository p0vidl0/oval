import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  payments,
  registrations,
  serviceOrders,
  trainingSessions,
} from "@/lib/db/schema";
import { isPendingStorageLapsed } from "@/lib/domain/service-order/pricing";
import {
  getPaymentProviderId,
  isTbankPaymentProvider,
} from "@/lib/payments/config";
import { resetPaymentForRetry } from "@/lib/payments/reset-payment";
import {
  BUNDLED_EQUIPMENT_MESSAGE,
  isEquipmentOrderBundledWithTrainingPayment,
} from "@/lib/payments/training-equipment-checkout";

type PaymentRow = typeof payments.$inferSelect;

export type EnsurePaymentInput = {
  userId: string;
  amountCents: number;
  currency: string;
} & (
  | { kind: "training"; registrationId: string }
  | { kind: "storage" | "rental"; serviceOrderId: string }
);

/** Создаёт или находит один платёж покупки. Правила записи и заказа — в обёртках. */
export async function ensurePayment(
  input: EnsurePaymentInput,
): Promise<{ ok: true; payment: PaymentRow } | { ok: false; error: string }> {
  const existing =
    input.kind === "training"
      ? await getPaymentByRegistrationId(input.registrationId)
      : await getPaymentByServiceOrderId(input.serviceOrderId);
  if (!existing) {
    const provider = getPaymentProviderId();
    const id = crypto.randomUUID();
    const externalId = isTbankPaymentProvider()
      ? null
      : `${provider}_${id.slice(0, 8)}`;
    await db
      .insert(payments)
      .values(paymentsInsert(input, id, provider, externalId));
    const created =
      input.kind === "training"
        ? await getPaymentByRegistrationId(input.registrationId)
        : await getPaymentByServiceOrderId(input.serviceOrderId);
    if (!created) {
      return { ok: false, error: "Не удалось создать платёж" };
    }
    return { ok: true, payment: created };
  }
  if (existing.status === "pending" || existing.status === "failed") {
    return { ok: true, payment: existing };
  }
  // Покупка ждёт оплаты, а платёж остался от возврата
  // (строки, перезаписанные до частичного unique; см. reset-payment.ts).
  const payment = await resetPaymentForRetry(db, existing, {
    amountCents: input.amountCents,
    currency: input.currency,
  });
  return { ok: true, payment };
}

function paymentsInsert(
  input: EnsurePaymentInput,
  id: string,
  provider: string,
  externalId: string | null,
) {
  return {
    id,
    userId: input.userId,
    kind: input.kind,
    amountCents: input.amountCents,
    currency: input.currency,
    status: "pending" as const,
    provider,
    externalId,
    ...(input.kind === "training"
      ? { registrationId: input.registrationId }
      : { serviceOrderId: input.serviceOrderId }),
  };
}

export async function getRegistrationWithSession(registrationId: string) {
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
    .where(eq(registrations.id, registrationId))
    .limit(1);
  return rows[0] ?? null;
}

export async function getPaymentByRegistrationId(registrationId: string) {
  const rows = await db
    .select()
    .from(payments)
    .where(eq(payments.registrationId, registrationId))
    .limit(1);
  return rows[0] ?? null;
}

type PaymentReader = {
  select: typeof db.select;
};

/** Платёж исходной покупки: после переноса строка остаётся на старой записи. */
export async function getTrainingPaymentForRegistration(
  registrationId: string,
  executor: PaymentReader = db,
): Promise<PaymentRow | null> {
  let currentId: string | null = registrationId;
  for (let hop = 0; hop < 20 && currentId; hop += 1) {
    const payRows = await executor
      .select()
      .from(payments)
      .where(eq(payments.registrationId, currentId))
      .limit(1);
    const payment = payRows[0];
    // На цели после переноса может остаться отменённый checkout — это не покупка.
    if (payment && payment.status === "succeeded") return payment;
    const regRows = await executor
      .select({
        transferredFromRegistrationId:
          registrations.transferredFromRegistrationId,
      })
      .from(registrations)
      .where(eq(registrations.id, currentId))
      .limit(1);
    currentId = regRows[0]?.transferredFromRegistrationId ?? null;
  }
  return null;
}

/** Актуальная оплаченная запись после одного или нескольких переносов. */
export async function getCurrentPaidRegistrationIdForPayment(
  registrationId: string,
): Promise<string> {
  let currentId = registrationId;
  for (let hop = 0; hop < 20; hop += 1) {
    const currentRows = await db
      .select({
        id: registrations.id,
        status: registrations.status,
        paymentState: registrations.paymentState,
      })
      .from(registrations)
      .where(eq(registrations.id, currentId))
      .limit(1);
    const current = currentRows[0];
    if (current?.status === "active" && current.paymentState === "paid") {
      return current.id;
    }
    const nextRows = await db
      .select({ id: registrations.id })
      .from(registrations)
      .where(eq(registrations.transferredFromRegistrationId, currentId))
      .limit(1);
    if (!nextRows[0]) return currentId;
    currentId = nextRows[0].id;
  }
  return currentId;
}

export async function getPaymentByServiceOrderId(serviceOrderId: string) {
  const rows = await db
    .select()
    .from(payments)
    .where(eq(payments.serviceOrderId, serviceOrderId))
    .limit(1);
  return rows[0] ?? null;
}

export async function ensurePaymentForRegistration(
  registrationId: string,
  userId: string,
) {
  const row = await getRegistrationWithSession(registrationId);
  if (!row) {
    return { ok: false as const, error: "Запись не найдена" };
  }
  const { registration, session } = row;
  if (registration.userId !== userId) {
    return { ok: false as const, error: "Запись не найдена" };
  }

  if (
    registration.status === "active" &&
    registration.paymentState === "paid"
  ) {
    return {
      ok: true as const,
      registration,
      session,
      payment: null,
      free: false,
    };
  }

  if (session.priceCents <= 0) {
    return { ok: false as const, error: "Бесплатная запись без оплаты" };
  }

  if (!session.onlinePaymentEnabled) {
    return {
      ok: false as const,
      error: "Онлайн-оплата для этой тренировки отключена",
    };
  }

  if (session.currency !== "RUB" && isTbankPaymentProvider()) {
    return {
      ok: false as const,
      error: "Онлайн-оплата доступна только в рублях",
    };
  }

  if (registration.status !== "active" || registration.paymentState !== "due") {
    return { ok: false as const, error: "Запись недоступна для оплаты" };
  }

  const ensured = await ensurePayment({
    kind: "training",
    registrationId: registration.id,
    userId: registration.userId,
    amountCents: session.priceCents,
    currency: session.currency,
  });
  if (!ensured.ok) return ensured;

  return {
    ok: true as const,
    registration,
    session,
    payment: ensured.payment,
    free: false,
  };
}

/** Неоплаченный заказ можно оплатить, даже если тариф уже выключили. */
export async function ensurePaymentForServiceOrder(
  orderId: string,
  userId: string,
  now = new Date(),
) {
  const rows = await db
    .select({
      order: serviceOrders,
      session: trainingSessions,
    })
    .from(serviceOrders)
    .leftJoin(
      trainingSessions,
      eq(serviceOrders.trainingSessionId, trainingSessions.id),
    )
    .where(eq(serviceOrders.id, orderId))
    .limit(1);
  const row = rows[0];
  if (!row || row.order.userId !== userId) {
    return { ok: false as const, error: "Заказ не найден" };
  }
  const { order, session } = row;
  if (order.status === "active") {
    return {
      ok: true as const,
      order,
      session,
      payment: null,
      alreadyPaid: true as const,
    };
  }
  if (order.status !== "pending" || isPendingStorageLapsed(order, now)) {
    return { ok: false as const, error: "Заказ недоступен для оплаты" };
  }
  if (
    order.kind === "rental" &&
    (await isEquipmentOrderBundledWithTrainingPayment(order.id))
  ) {
    return {
      ok: false as const,
      error: BUNDLED_EQUIPMENT_MESSAGE,
    };
  }
  if (order.currency !== "RUB" && isTbankPaymentProvider()) {
    return {
      ok: false as const,
      error: "Онлайн-оплата доступна только в рублях",
    };
  }
  const ensured = await ensurePayment({
    kind: order.kind,
    serviceOrderId: order.id,
    userId: order.userId,
    amountCents: order.amountCents,
    currency: order.currency,
  });
  if (!ensured.ok) return ensured;
  return {
    ok: true as const,
    order,
    session,
    payment: ensured.payment,
    alreadyPaid: false as const,
  };
}
