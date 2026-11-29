/**
 * Заказы хранения и аренды. Без auth и revalidate — их делают server actions.
 * Строки не удаляем: закрытие меняет статус.
 */
import { and, eq, inArray } from "drizzle-orm";
import { insertServiceOrderEvents } from "@/lib/bike-services/events";
import { closeLapsedPendingStorageOrders } from "@/lib/bike-services/payability";
import {
  readBikeRentalPriceCents,
  readBikeStoragePriceCents,
} from "@/lib/config/bike-services";
import type { db } from "@/lib/db/client";
import { db as database } from "@/lib/db/client";
import {
  payments,
  registrations,
  serviceOrders,
  serviceTariffs,
  trainingSessions,
} from "@/lib/db/schema";
import { PAID_CANCEL_MESSAGE } from "@/lib/domain/registration/types";
import { describeServiceOrder } from "@/lib/domain/service-order/describe";
import {
  currentClubMonth,
  endOfClubDay,
  isValidRefundLastDay,
  isValidStartDay,
  nextMonthAvailable,
  shiftClubMonth,
  storagePeriodBounds,
  storagePrice,
  storageRefundAmount,
} from "@/lib/domain/service-order/pricing";
import { countHeldRentalSeats } from "@/lib/domain/service-order/rental-capacity";
import { markServiceOrderPaid } from "@/lib/payments/mark-paid";
import { storageRefundItemName } from "@/lib/payments/purpose";
import { refundProviderPaymentIfNeeded } from "@/lib/payments/refund-with-provider";
import { buildServiceRefundReceipt } from "@/lib/payments/reverse-capture";
import { buildTbankReceipt } from "@/lib/payments/tbank/receipt";
import {
  isRegistrationOpen,
  REGISTRATION_BLOCK_MESSAGES,
} from "@/lib/training/registration-rules";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

type OnsiteMethod = "cash" | "bank_transfer";

const BIKE_NOTE_MAX = 200;

export async function createStorageOrder(params: {
  userId: string;
  month: string;
  startDay: number;
  bikeNote?: string | null;
  now?: Date;
}): Promise<Result<{ orderId: string; amountCents: number }>> {
  const now = params.now ?? new Date();
  const note = normalizeBikeNote(params.bikeNote);
  if (!isNote(note)) return note;
  const plan = planStorage({
    month: params.month,
    startDay: params.startDay,
    now,
  });
  if (!plan.ok) return plan;

  try {
    return await database.transaction(async (tx) => {
      const tariff = await readTariff(tx, "storage");
      if (!tariff?.enabled) {
        return { ok: false as const, error: "Хранение сейчас не оформляется" };
      }
      await closeLapsedPendingStorageOrders(tx, {
        userId: params.userId,
        now,
        periodMonth: plan.month,
      });
      const orderId = crypto.randomUUID();
      await tx.insert(serviceOrders).values({
        id: orderId,
        userId: params.userId,
        kind: "storage",
        status: "pending",
        periodMonth: plan.month,
        periodStartsAt: plan.startsAt,
        periodEndsAt: plan.endsAt,
        amountCents: plan.amountCents,
        currency: "RUB",
        bikeNote: note,
        source: "self",
      });
      await insertServiceOrderEvents(tx, [
        {
          orderId,
          kind: "created",
          actorUserId: params.userId,
          payload: {
            month: plan.month,
            startDay: params.startDay,
            amountCents: plan.amountCents,
          },
        },
      ]);
      return {
        ok: true as const,
        orderId,
        amountCents: plan.amountCents,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, error: "На этот месяц заказ уже есть" };
    }
    throw error;
  }
}

export async function createRentalOrder(params: {
  userId: string;
  sessionId: string;
  now?: Date;
}): Promise<Result<{ orderId: string; amountCents: number }>> {
  const now = params.now ?? new Date();
  try {
    return await database.transaction(async (tx) => {
      const gate = await prepareRental(tx, {
        userId: params.userId,
        sessionId: params.sessionId,
        now,
        requireOpenWindow: true,
      });
      if (!gate.ok) return gate;
      const orderId = crypto.randomUUID();
      await tx.insert(serviceOrders).values({
        id: orderId,
        userId: params.userId,
        kind: "rental",
        status: "pending",
        trainingSessionId: params.sessionId,
        amountCents: gate.amountCents,
        currency: "RUB",
        source: "self",
      });
      await insertServiceOrderEvents(tx, [
        {
          orderId,
          kind: "created",
          actorUserId: params.userId,
          payload: {
            sessionId: params.sessionId,
            amountCents: gate.amountCents,
          },
        },
      ]);
      return { ok: true as const, orderId, amountCents: gate.amountCents };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, error: "На эту тренировку аренда уже оформлена" };
    }
    throw error;
  }
}

export async function cancelServiceOrder(params: {
  orderId: string;
  actorUserId: string;
  viewer: "participant" | "staff";
  source: "user" | "admin";
  now?: Date;
}): Promise<Result<{ sessionId: string | null }>> {
  const now = params.now ?? new Date();
  return database.transaction(async (tx) => {
    const order = await lockOrder(tx, params.orderId);
    if (!order) return { ok: false as const, error: "Заказ не найден" };
    if (
      params.viewer === "participant" &&
      order.userId !== params.actorUserId
    ) {
      return { ok: false as const, error: "Forbidden" };
    }
    const view = describeServiceOrder({ order, viewer: params.viewer, now });
    if (!view.actions.cancel) {
      if (order.status === "active") {
        return { ok: false as const, error: PAID_CANCEL_MESSAGE };
      }
      return { ok: false as const, error: "Заказ уже закрыт" };
    }
    await tx
      .update(serviceOrders)
      .set({
        status: "cancelled",
        cancelledBy: params.source,
        updatedAt: now,
      })
      .where(eq(serviceOrders.id, order.id));
    await insertServiceOrderEvents(tx, [
      {
        orderId: order.id,
        kind: "cancelled",
        actorUserId: params.actorUserId,
        payload: { cancelledBy: params.source },
      },
    ]);
    return { ok: true as const, sessionId: order.trainingSessionId };
  });
}

/** Пометка «как узнать велосипед» на всех незакрытых заказах хранения. */
export async function updateStorageBikeNote(params: {
  userId: string;
  bikeNote?: string | null;
  now?: Date;
}): Promise<Result<{ updated: number }>> {
  const now = params.now ?? new Date();
  const note = normalizeBikeNote(params.bikeNote);
  if (!isNote(note)) return note;
  return database.transaction(async (tx) => {
    const orders = await tx
      .select()
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.userId, params.userId),
          eq(serviceOrders.kind, "storage"),
          inArray(serviceOrders.status, ["pending", "active"]),
        ),
      )
      .for("update");
    if (orders.length === 0) {
      return { ok: false as const, error: "Нет заказа хранения" };
    }
    const changed = orders.filter((order) => (order.bikeNote ?? null) !== note);
    if (changed.length > 0) {
      await tx
        .update(serviceOrders)
        .set({ bikeNote: note, updatedAt: now })
        .where(
          inArray(
            serviceOrders.id,
            changed.map((order) => order.id),
          ),
        );
      await insertServiceOrderEvents(
        tx,
        changed.map((order) => ({
          orderId: order.id,
          kind: "note_changed" as const,
          actorUserId: params.userId,
          payload: { previous: order.bikeNote, bikeNote: note },
        })),
      );
    }
    return { ok: true as const, updated: changed.length };
  });
}

export async function staffAcceptServicePayment(
  params: {
    userId: string;
    method: OnsiteMethod;
    actorUserId: string;
    now?: Date;
  } & (
    | {
        kind: "storage";
        month: string;
        startDay: number;
        bikeNote?: string | null;
      }
    | { kind: "rental"; sessionId: string }
  ),
): Promise<Result<{ orderId: string; amountCents: number }>> {
  const now = params.now ?? new Date();
  if (params.kind === "storage") {
    const note = normalizeBikeNote(params.bikeNote);
    if (!isNote(note)) return note;
    const plan = planStorage({
      month: params.month,
      startDay: params.startDay,
      now,
    });
    if (!plan.ok) return plan;
    try {
      const created = await database.transaction(async (tx) => {
        const tariff = await readTariff(tx, "storage");
        if (!tariff?.enabled) {
          return {
            ok: false as const,
            error: "Хранение сейчас не оформляется",
          };
        }
        await closeLapsedPendingStorageOrders(tx, {
          userId: params.userId,
          now,
          periodMonth: plan.month,
        });
        const order = await insertPendingStaffOrder(tx, {
          userId: params.userId,
          actorUserId: params.actorUserId,
          kind: "storage",
          amountCents: plan.amountCents,
          bikeNote: note,
          periodMonth: plan.month,
          periodStartsAt: plan.startsAt,
          periodEndsAt: plan.endsAt,
          trainingSessionId: null,
          payload: { month: plan.month, startDay: params.startDay },
        });
        return { ok: true as const, ...order };
      });
      if (!created.ok) return created;
      return finishStaffPayment(created, params.method, params.actorUserId);
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { ok: false, error: "На этот месяц заказ уже есть" };
      }
      throw error;
    }
  }

  try {
    const created = await database.transaction(async (tx) => {
      const gate = await prepareRental(tx, {
        userId: params.userId,
        sessionId: params.sessionId,
        now,
        requireOpenWindow: false,
      });
      if (!gate.ok) return gate;
      const order = await insertPendingStaffOrder(tx, {
        userId: params.userId,
        actorUserId: params.actorUserId,
        kind: "rental",
        amountCents: gate.amountCents,
        bikeNote: null,
        periodMonth: null,
        periodStartsAt: null,
        periodEndsAt: null,
        trainingSessionId: params.sessionId,
        payload: { sessionId: params.sessionId },
      });
      return { ok: true as const, ...order };
    });
    if (!created.ok) return created;
    return finishStaffPayment(created, params.method, params.actorUserId);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, error: "На эту тренировку аренда уже оформлена" };
    }
    throw error;
  }
}

/**
 * Полный возврат или частичный для хранения.
 * Онлайн-платёж Т-Банка: сначала Cancel, и только потом БД.
 */
export async function refundServiceOrder(
  params: {
    orderId: string;
    actorUserId: string;
    now?: Date;
  } & ({ mode: "full" } | { mode: "partial"; lastDay: string }),
): Promise<Result<{ amountCents: number; sessionId: string | null }>> {
  const now = params.now ?? new Date();
  const rows = await database
    .select()
    .from(serviceOrders)
    .where(eq(serviceOrders.id, params.orderId))
    .limit(1);
  const order = rows[0];
  if (!order) return { ok: false, error: "Заказ не найден" };
  const view = describeServiceOrder({ order, viewer: "staff", now });
  if (!view.actions.refund) {
    return { ok: false, error: "Возврат недоступен" };
  }
  if (params.mode === "partial" && order.kind !== "storage") {
    return { ok: false, error: "Частичный возврат только для хранения" };
  }

  let refundCents = order.amountCents;
  let nextEndsAt: Date | null = null;
  if (params.mode === "partial") {
    if (!order.periodStartsAt || !order.periodEndsAt) {
      return { ok: false, error: "У заказа нет периода хранения" };
    }
    if (
      !isValidRefundLastDay(
        {
          periodStartsAt: order.periodStartsAt,
          periodEndsAt: order.periodEndsAt,
        },
        params.lastDay,
      )
    ) {
      return { ok: false, error: "Укажите последний день хранения" };
    }
    const amount = storageRefundAmount({
      order: {
        amountCents: order.amountCents,
        periodStartsAt: order.periodStartsAt,
        periodEndsAt: order.periodEndsAt,
      },
      lastDay: params.lastDay,
    });
    if (amount === null || amount <= 0) {
      return { ok: false, error: "Укажите последний день хранения" };
    }
    refundCents = amount;
    nextEndsAt = endOfClubDay(params.lastDay);
  }

  const payRows = await database
    .select()
    .from(payments)
    .where(eq(payments.serviceOrderId, order.id))
    .limit(1);
  const pay = payRows[0];
  if (pay) {
    const fullReceipt = await buildServiceRefundReceipt(pay.id, refundCents);
    const bank = await refundProviderPaymentIfNeeded(
      pay.id,
      params.mode === "partial"
        ? {
            amountCents: refundCents,
            receipt: buildTbankReceipt({
              itemName: storageRefundItemName(
                dayAfterKey(params.lastDay),
                order.periodEndsAt ?? dayAfterKey(params.lastDay),
              ),
              amountCents: refundCents,
              contact: receiptContact(pay.metadata),
            }),
          }
        : fullReceipt
          ? { amountCents: refundCents, receipt: fullReceipt }
          : { amountCents: refundCents },
    );
    if (!bank.ok) return bank;
  }

  return database.transaction(async (tx) => {
    const locked = await lockOrder(tx, order.id);
    if (!locked) return { ok: false as const, error: "Заказ не найден" };
    const again = describeServiceOrder({
      order: locked,
      viewer: "staff",
      now,
    });
    if (!again.actions.refund) {
      return { ok: false as const, error: "Возврат недоступен" };
    }
    const previousEndsAt = locked.periodEndsAt?.toISOString() ?? null;
    if (params.mode === "full") {
      await tx
        .update(serviceOrders)
        .set({
          status: "refunded",
          refundedAmountCents: refundCents,
          refundedAt: now,
          refundedBy: params.actorUserId,
          updatedAt: now,
        })
        .where(eq(serviceOrders.id, locked.id));
    } else {
      await tx
        .update(serviceOrders)
        .set({
          periodEndsAt: nextEndsAt,
          refundedAmountCents: refundCents,
          refundedAt: now,
          refundedBy: params.actorUserId,
          updatedAt: now,
        })
        .where(eq(serviceOrders.id, locked.id));
    }
    if (pay) {
      await tx
        .update(payments)
        .set({
          status: params.mode === "full" ? "cancelled" : pay.status,
          refundedAmountCents: refundCents,
          metadata: {
            ...(pay.metadata ?? {}),
            refundedAt: now.toISOString(),
            refundedBy: params.actorUserId,
          },
          updatedAt: now,
        })
        .where(eq(payments.id, pay.id));
    }
    await insertServiceOrderEvents(tx, [
      {
        orderId: locked.id,
        kind: params.mode === "full" ? "refunded" : "partially_refunded",
        actorUserId: params.actorUserId,
        payload: {
          amountCents: refundCents,
          previousPeriodEndsAt: previousEndsAt,
          periodEndsAt:
            params.mode === "partial"
              ? (nextEndsAt?.toISOString() ?? null)
              : previousEndsAt,
          paymentId: pay?.id ?? null,
        },
      },
    ]);
    return {
      ok: true as const,
      amountCents: refundCents,
      sessionId: locked.trainingSessionId,
    };
  });
}

/** Закрывает неоплаченные аренды. Оплаченные остаются до возврата тренером. */
export async function closeRentalsForSession(
  tx: Tx,
  params: {
    sessionId: string;
    reason: "session_cancelled" | "registration_cancelled";
    userId?: string;
    actorUserId: string | null;
    now?: Date;
  },
): Promise<number> {
  const now = params.now ?? new Date();
  const filters = [
    eq(serviceOrders.trainingSessionId, params.sessionId),
    eq(serviceOrders.kind, "rental"),
    eq(serviceOrders.status, "pending"),
  ];
  if (params.userId) filters.push(eq(serviceOrders.userId, params.userId));
  const closed = await tx
    .update(serviceOrders)
    .set({
      status: "cancelled",
      cancelledBy: params.reason,
      updatedAt: now,
    })
    .where(and(...filters))
    .returning({ id: serviceOrders.id });
  await insertServiceOrderEvents(
    tx,
    closed.map((row) => ({
      orderId: row.id,
      kind: "cancelled" as const,
      actorUserId: params.actorUserId,
      payload: { cancelledBy: params.reason },
    })),
  );
  return closed.length;
}

/** Банк уже вернул деньги. Полный возврат в БД, без повторного Cancel. */
export async function applyBankServiceRefund(orderId: string): Promise<{
  sessionId: string | null;
} | null> {
  return database.transaction(async (tx) => {
    const locked = await lockOrder(tx, orderId);
    if (!locked || locked.status === "refunded") {
      return { sessionId: locked?.trainingSessionId ?? null };
    }
    if (locked.status !== "active") return null;
    const now = new Date();
    await tx
      .update(serviceOrders)
      .set({
        status: "refunded",
        refundedAmountCents: locked.amountCents,
        refundedAt: now,
        updatedAt: now,
      })
      .where(eq(serviceOrders.id, locked.id));
    const payRows = await tx
      .select()
      .from(payments)
      .where(eq(payments.serviceOrderId, locked.id))
      .limit(1);
    const pay = payRows[0];
    if (pay) {
      await tx
        .update(payments)
        .set({
          status: "cancelled",
          refundedAmountCents: locked.amountCents,
          updatedAt: now,
        })
        .where(eq(payments.id, pay.id));
    }
    await insertServiceOrderEvents(tx, [
      {
        orderId: locked.id,
        kind: "refunded",
        actorUserId: null,
        payload: {
          amountCents: locked.amountCents,
          source: "provider",
          paymentId: pay?.id ?? null,
        },
      },
    ]);
    return { sessionId: locked.trainingSessionId };
  });
}

function planStorage(params: { month: string; startDay: number; now: Date }):
  | {
      ok: true;
      month: string;
      amountCents: number;
      startsAt: Date;
      endsAt: Date;
    }
  | { ok: false; error: string } {
  const current = currentClubMonth(params.now);
  const next = shiftClubMonth(current, 1);
  if (params.month === next) {
    if (!nextMonthAvailable(params.now)) {
      return { ok: false, error: "Следующий месяц можно оплатить с 25-го" };
    }
    if (params.startDay !== 1) {
      return {
        ok: false,
        error: "Следующий месяц оплачивается целиком, с 1-го",
      };
    }
  } else if (params.month !== current) {
    return { ok: false, error: "Этот месяц оплатить нельзя" };
  }
  if (!isValidStartDay(params.month, params.startDay)) {
    return { ok: false, error: "Выберите день этого месяца" };
  }
  const amountCents = storagePrice({
    monthPriceCents: readBikeStoragePriceCents(),
    month: params.month,
    startDay: params.startDay,
  });
  const bounds = storagePeriodBounds(params.month, params.startDay);
  return { ok: true, month: params.month, amountCents, ...bounds };
}

async function prepareRental(
  tx: Tx,
  params: {
    userId: string;
    sessionId: string;
    now: Date;
    requireOpenWindow: boolean;
  },
): Promise<Result<{ amountCents: number }>> {
  const tariff = await readTariff(tx, "rental");
  if (!tariff?.enabled) {
    return { ok: false, error: "Аренда сейчас не оформляется" };
  }
  const session = await lockSession(tx, params.sessionId);
  if (!session) return { ok: false, error: "Тренировка не найдена" };
  if (session.status !== "scheduled") {
    return { ok: false, error: "Тренировка отменена" };
  }
  const registration = await tx
    .select({ id: registrations.id })
    .from(registrations)
    .where(
      and(
        eq(registrations.userId, params.userId),
        eq(registrations.trainingSessionId, params.sessionId),
        eq(registrations.status, "active"),
      ),
    )
    .limit(1);
  if (!registration[0]) {
    return {
      ok: false,
      error: "Аренда доступна только при записи на тренировку",
    };
  }
  if (params.requireOpenWindow) {
    const gate = isRegistrationOpen({
      now: params.now,
      sessionStatus: session.status,
      startsAt: session.startsAt,
      registrationEnabled: session.registrationEnabled,
      registrationOpensAt: session.registrationOpensAt,
      registrationClosesAt: session.registrationClosesAt,
      activeCount: 0,
      capacity: null,
      userHasActiveRegistration: false,
    });
    if (!gate.open) {
      return { ok: false, error: REGISTRATION_BLOCK_MESSAGES[gate.reason] };
    }
  }
  if (tariff.rentalCapacity !== null) {
    const open = await tx
      .select({
        status: serviceOrders.status,
        createdAt: serviceOrders.createdAt,
      })
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.trainingSessionId, params.sessionId),
          eq(serviceOrders.kind, "rental"),
          inArray(serviceOrders.status, ["pending", "active"]),
        ),
      );
    const taken = countHeldRentalSeats(open, params.now);
    if (taken >= tariff.rentalCapacity) {
      return { ok: false, error: "Велосипедов клуба не осталось" };
    }
  }
  return { ok: true, amountCents: readBikeRentalPriceCents() };
}

async function insertPendingStaffOrder(
  tx: Tx,
  params: {
    userId: string;
    actorUserId: string;
    kind: "storage" | "rental";
    amountCents: number;
    bikeNote: string | null;
    periodMonth: string | null;
    periodStartsAt: Date | null;
    periodEndsAt: Date | null;
    trainingSessionId: string | null;
    payload: Record<string, unknown>;
  },
): Promise<{ orderId: string; amountCents: number }> {
  const orderId = crypto.randomUUID();
  await tx.insert(serviceOrders).values({
    id: orderId,
    userId: params.userId,
    kind: params.kind,
    status: "pending",
    periodMonth: params.periodMonth,
    periodStartsAt: params.periodStartsAt,
    periodEndsAt: params.periodEndsAt,
    trainingSessionId: params.trainingSessionId,
    amountCents: params.amountCents,
    currency: "RUB",
    bikeNote: params.bikeNote,
    source: "staff",
  });
  await insertServiceOrderEvents(tx, [
    {
      orderId,
      kind: "created",
      actorUserId: params.actorUserId,
      payload: { ...params.payload, source: "staff" },
    },
  ]);
  return { orderId, amountCents: params.amountCents };
}

async function finishStaffPayment(
  created: { orderId: string; amountCents: number },
  method: OnsiteMethod,
  actorUserId: string,
): Promise<Result<{ orderId: string; amountCents: number }>> {
  const paid = await markServiceOrderPaid({
    orderId: created.orderId,
    method,
    actorUserId,
  });
  if (!paid.ok) return paid;
  return { ok: true, ...created };
}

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

function dayAfterKey(dayKey: string): Date {
  return new Date(Date.parse(`${dayKey}T00:00:00+06:00`) + 86_400_000);
}

async function readTariff(tx: Tx, kind: "storage" | "rental") {
  const rows = await tx
    .select()
    .from(serviceTariffs)
    .where(eq(serviceTariffs.kind, kind))
    .limit(1);
  return rows[0] ?? null;
}

async function lockSession(tx: Tx, sessionId: string) {
  const rows = await tx
    .select()
    .from(trainingSessions)
    .where(eq(trainingSessions.id, sessionId))
    .for("update");
  return rows[0] ?? null;
}

async function lockOrder(tx: Tx, orderId: string) {
  const rows = await tx
    .select()
    .from(serviceOrders)
    .where(eq(serviceOrders.id, orderId))
    .for("update");
  return rows[0] ?? null;
}

function normalizeBikeNote(
  note: string | null | undefined,
): string | null | { ok: false; error: string } {
  const trimmed = note?.trim() ?? "";
  if (!trimmed) return null;
  if (trimmed.length > BIKE_NOTE_MAX) {
    return { ok: false, error: "Слишком длинная пометка" };
  }
  return trimmed;
}

function isNote(
  note: string | null | { ok: false; error: string },
): note is string | null {
  return note === null || typeof note === "string";
}

function isUniqueViolation(error: unknown): boolean {
  const current = error as { code?: string; cause?: { code?: string } } | null;
  return current?.code === "23505" || current?.cause?.code === "23505";
}
