import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getUserBikeState } from "@/lib/bike-services/queries";
import {
  createRentalOrder,
  createStorageOrder,
  refundServiceOrder,
  staffAcceptServicePayment,
} from "@/lib/bike-services/service";
import { updateServiceTariff } from "@/lib/bike-services/tariffs";
import { db } from "@/lib/db/client";
import { payments, serviceOrderEvents, serviceOrders } from "@/lib/db/schema";
import {
  clubDayKey,
  monthNominative,
  storagePrice,
} from "@/lib/domain/service-order/pricing";
import { RENTAL_HOLD_MS } from "@/lib/domain/service-order/rental-capacity";
import { ensurePaymentForServiceOrder } from "@/lib/payments/checkout";
import { confirmPaymentSucceeded } from "@/lib/payments/confirm-payment";
import { markServiceOrderPaid } from "@/lib/payments/mark-paid";
import { cancelUserRegistration } from "@/lib/training/registrations";
import { cancelTrainingSession } from "@/lib/training/session-service";
import {
  clubMorning,
  currentClubMonth,
  daysAfter,
  endOfClubDay,
  integrationNow,
  pickPartialRefundLastDay,
  STORAGE_MONTH_PRICE_CENTS,
  shiftClubDayKey,
  shiftClubMonth,
  storageFullMonthFixture,
  storagePartialFixture,
  whenNextMonthOpen,
} from "./helpers/club-time";
import {
  seedPublishedAnnouncement,
  seedRegistration,
  seedUser,
} from "./helpers/seed";
import { useIntegrationDb } from "./helpers/setup";

const run = process.env.OVAL_INTEGRATION === "1" ? describe : describe.skip;

run("bike services", () => {
  useIntegrationDb();

  beforeEach(() => {
    process.env.PAYMENT_PROVIDER = "mock";
  });

  it("prices storage from the start day and rejects a second open order", async () => {
    await enable("storage");
    const userId = await seedUser();
    process.env.BIKE_STORAGE_PRICE_RUB = "2000";
    const fx = storagePartialFixture();
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: fx.startDay,
      now: fx.now,
    });
    expect(created).toMatchObject({
      ok: true,
      amountCents: storagePrice({
        monthPriceCents: STORAGE_MONTH_PRICE_CENTS,
        month: fx.month,
        startDay: fx.startDay,
      }),
    });
    if (!created.ok) return;
    expect(created.amountCents).toBe(fx.amountCents);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order).toMatchObject({
      status: "pending",
      source: "self",
      periodMonth: fx.month,
      amountCents: fx.amountCents,
    });
    expect(order?.periodStartsAt?.toISOString()).toBe(
      fx.startsAt.toISOString(),
    );
    expect(order?.periodEndsAt?.toISOString()).toBe(fx.endsAt.toISOString());

    const again = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    expect(again).toMatchObject({
      ok: false,
      error: "На этот месяц заказ уже есть",
    });
  });

  it("rejects a partial next month and a disabled tariff", async () => {
    const now = integrationNow();
    const userId = await seedUser("storage-off");
    const disabled = await createStorageOrder({
      userId,
      month: currentClubMonth(now),
      startDay: 1,
      now,
    });
    expect(disabled.ok).toBe(false);

    await enable("storage");
    const openNext = whenNextMonthOpen(now);
    const nextMonth = shiftClubMonth(currentClubMonth(openNext), 1);
    const partialNext = await createStorageOrder({
      userId,
      month: nextMonth,
      startDay: 10,
      now: openNext,
    });
    expect(partialNext).toMatchObject({
      ok: false,
      error: "Следующий месяц оплачивается целиком, с 1-го",
    });
    const tooEarly = await createStorageOrder({
      userId,
      month: nextMonth,
      startDay: 1,
      now: clubMorning(18, now),
    });
    expect(tooEarly).toMatchObject({
      ok: false,
      error: "Следующий месяц можно оплатить с 25-го",
    });
  });

  it("fixes the rental price from env and refuses a rider who is not registered", async () => {
    await enable("rental");
    process.env.BIKE_RENTAL_PRICE_RUB = "750";
    const now = integrationNow();
    const userId = await seedUser();
    const { sessionId } = await seedPublishedAnnouncement();
    const missing = await createRentalOrder({
      userId,
      sessionId,
      now,
    });
    expect(missing).toMatchObject({
      ok: false,
      error: "Аренда доступна только при записи на тренировку",
    });

    await seedRegistration(userId, sessionId);
    const created = await createRentalOrder({ userId, sessionId, now });
    expect(created).toMatchObject({ ok: true, amountCents: 75_000 });
    if (!created.ok) return;
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order?.amountCents).toBe(75_000);
  });

  it("lets only one of two parallel rentals take the last bike", async () => {
    await enable("rental", 1);
    const now = integrationNow();
    const { sessionId } = await seedPublishedAnnouncement({ capacity: 10 });
    const first = await seedUser("rental-a");
    const second = await seedUser("rental-b");
    await seedRegistration(first, sessionId);
    await seedRegistration(second, sessionId);
    const results = await Promise.all([
      createRentalOrder({ userId: first, sessionId, now }),
      createRentalOrder({ userId: second, sessionId, now }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)[0]?.error).toBe(
      "Велосипедов клуба не осталось",
    );
  });

  it("closes a pending rental when the registration or the session is cancelled", async () => {
    await enable("rental");
    const now = integrationNow();
    const userId = await seedUser();
    const paidUser = await seedUser("rental-paid");
    const leftUser = await seedUser("rental-left");
    const { sessionId } = await seedPublishedAnnouncement({ capacity: 10 });
    const registrationId = await seedRegistration(userId, sessionId);
    await seedRegistration(paidUser, sessionId);
    await seedRegistration(leftUser, sessionId);
    const coach = await seedUser("coach");
    const pending = await createRentalOrder({ userId, sessionId, now });
    const paid = await staffAcceptServicePayment({
      userId: paidUser,
      kind: "rental",
      sessionId,
      method: "cash",
      actorUserId: coach,
      now,
    });
    const stillPending = await createRentalOrder({
      userId: leftUser,
      sessionId,
      now,
    });
    expect(pending.ok && paid.ok && stillPending.ok).toBe(true);
    if (!pending.ok || !paid.ok || !stillPending.ok) return;

    const cancelled = await cancelUserRegistration(
      registrationId,
      userId,
      "participant",
    );
    expect(cancelled).toMatchObject({ ok: true });
    const [closed] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, pending.orderId));
    expect(closed).toMatchObject({
      status: "cancelled",
      cancelledBy: "registration_cancelled",
    });

    await cancelTrainingSession({
      sessionId,
      reason: "дождь",
      post: { mode: "none", title: "", body: "" },
      actorUserId: null,
    });
    const [kept] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, paid.orderId));
    expect(kept?.status).toBe("active");
    const [released] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, stillPending.orderId));
    expect(released).toMatchObject({
      status: "cancelled",
      cancelledBy: "session_cancelled",
    });
  });

  it("accepts a staff payment and refunds the unused part of storage", async () => {
    await enable("storage");
    process.env.BIKE_STORAGE_PRICE_RUB = "2000";
    const fx = storagePartialFixture();
    const userId = await seedUser();
    const coach = await seedUser("coach");
    const accepted = await staffAcceptServicePayment({
      userId,
      kind: "storage",
      month: fx.month,
      startDay: fx.startDay,
      method: "bank_transfer",
      actorUserId: coach,
      now: fx.now,
    });
    expect(accepted).toMatchObject({ ok: true, amountCents: fx.amountCents });
    if (!accepted.ok) return;
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.serviceOrderId, accepted.orderId));
    expect(pay).toMatchObject({
      kind: "storage",
      status: "succeeded",
      method: "bank_transfer",
      amountCents: fx.amountCents,
    });

    const state = await getUserBikeState(userId, fx.now);
    expect(state.storageOrders[0]?.view.label).toBe(
      `Оплачено · ${monthNominative(fx.month)}`,
    );

    const [orderBeforeRefund] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, accepted.orderId));
    if (!orderBeforeRefund?.periodStartsAt || !orderBeforeRefund.periodEndsAt) {
      throw new Error("order period");
    }
    const refundPlan = pickPartialRefundLastDay({
      amountCents: fx.amountCents,
      periodStartsAt: orderBeforeRefund.periodStartsAt,
      periodEndsAt: orderBeforeRefund.periodEndsAt,
    });

    const refund = await refundServiceOrder({
      orderId: accepted.orderId,
      actorUserId: coach,
      mode: "partial",
      lastDay: refundPlan.lastDay,
      now: fx.now,
    });
    expect(refund).toMatchObject({
      ok: true,
      amountCents: refundPlan.amountCents,
    });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, accepted.orderId));
    expect(order).toMatchObject({
      status: "active",
      refundedAmountCents: refundPlan.amountCents,
    });
    expect(order?.periodEndsAt?.toISOString()).toBe(
      endOfClubDay(refundPlan.lastDay).toISOString(),
    );
    const [updatedPay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, pay?.id ?? ""));
    expect(updatedPay).toMatchObject({
      status: "succeeded",
      refundedAmountCents: refundPlan.amountCents,
    });
    const events = await db
      .select()
      .from(serviceOrderEvents)
      .where(eq(serviceOrderEvents.orderId, accepted.orderId));
    expect(events.map((event) => event.kind)).toEqual([
      "created",
      "payment_succeeded",
      "partially_refunded",
    ]);

    const again = await refundServiceOrder({
      orderId: accepted.orderId,
      actorUserId: coach,
      mode: "full",
      now: fx.now,
    });
    expect(again).toMatchObject({ ok: false, error: "Возврат недоступен" });
  });

  it("cancels lapsed pending storage and allows a new order for the same month", async () => {
    await enable("storage");
    const fx = storagePartialFixture();
    const userId = await seedUser("lapse-storage");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: fx.startDay,
      now: fx.now,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const lapseEnd = endOfClubDay(shiftClubDayKey(clubDayKey(fx.now), 1));
    await db
      .update(serviceOrders)
      .set({ periodEndsAt: lapseEnd })
      .where(eq(serviceOrders.id, created.orderId));
    const later = daysAfter(fx.now, 3);
    const again = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: later,
    });
    expect(again.ok).toBe(true);
    const rows = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(rows.filter((row) => row.status === "pending")).toHaveLength(1);
    expect(rows.find((row) => row.id === created.orderId)?.status).toBe(
      "cancelled",
    );
  });

  it("rejects payment for lapsed storage and rental over capacity", async () => {
    await enable("storage");
    await enable("rental", 1);
    const fx = storageFullMonthFixture();
    const userId = await seedUser("pay-gate");
    const coach = await seedUser("pay-gate-coach");
    const afterLapse = daysAfter(fx.now, 3);
    const lapsedStorage = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    expect(lapsedStorage.ok).toBe(true);
    if (!lapsedStorage.ok) return;
    const ensured = await ensurePaymentForServiceOrder(
      lapsedStorage.orderId,
      userId,
      fx.now,
    );
    expect(ensured.ok).toBe(true);
    if (!ensured.ok || !ensured.payment) return;
    await db
      .update(serviceOrders)
      .set({
        periodEndsAt: endOfClubDay(shiftClubDayKey(clubDayKey(fx.now), 1)),
      })
      .where(eq(serviceOrders.id, lapsedStorage.orderId));
    const lapsedPay = await confirmPaymentSucceeded({
      paymentId: ensured.payment.id,
      provider: ensured.payment.provider,
      now: afterLapse,
    });
    expect(lapsedPay).toMatchObject({
      ok: false,
      error: "Срок оплаты хранения истёк",
    });
    const marked = await markServiceOrderPaid({
      orderId: lapsedStorage.orderId,
      method: "cash",
      actorUserId: coach,
      now: afterLapse,
    });
    expect(marked).toMatchObject({ ok: false });

    const now = integrationNow();
    const { sessionId } = await seedPublishedAnnouncement({ capacity: 10 });
    const lateA = await seedUser("rental-late-a");
    const lateB = await seedUser("rental-late-b");
    await seedRegistration(lateA, sessionId);
    await seedRegistration(lateB, sessionId);
    const pendingA = await createRentalOrder({
      userId: lateA,
      sessionId,
      now,
    });
    expect(pendingA.ok).toBe(true);
    if (!pendingA.ok) return;
    await db
      .update(serviceOrders)
      .set({ createdAt: now })
      .where(eq(serviceOrders.id, pendingA.orderId));
    const heldExpired = new Date(now.getTime() + RENTAL_HOLD_MS + 1);
    const paidB = await staffAcceptServicePayment({
      userId: lateB,
      kind: "rental",
      sessionId,
      method: "cash",
      actorUserId: coach,
      now: heldExpired,
    });
    expect(paidB.ok).toBe(true);
    const payA = await ensurePaymentForServiceOrder(
      pendingA.orderId,
      lateA,
      heldExpired,
    );
    expect(payA.ok).toBe(true);
    if (!payA.ok || !payA.payment) return;
    const confirmA = await confirmPaymentSucceeded({
      paymentId: payA.payment.id,
      provider: payA.payment.provider,
      now: heldExpired,
    });
    expect(confirmA).toMatchObject({
      ok: false,
      error: "Велосипедов клуба не осталось",
    });
  });

  it("blocks registration cancel when club bike rental is paid", async () => {
    await enable("rental");
    const now = integrationNow();
    const userId = await seedUser("reg-rental");
    const coach = await seedUser("reg-rental-coach");
    const { sessionId } = await seedPublishedAnnouncement();
    const registrationId = await seedRegistration(userId, sessionId);
    const paid = await staffAcceptServicePayment({
      userId,
      kind: "rental",
      sessionId,
      method: "cash",
      actorUserId: coach,
      now,
    });
    expect(paid.ok).toBe(true);
    const cancelled = await cancelUserRegistration(
      registrationId,
      userId,
      "participant",
    );
    expect(cancelled).toMatchObject({ ok: false });
  });
});

async function enable(kind: "storage" | "rental", rentalCapacity?: number) {
  const actorUserId = await seedUser("tariff-admin");
  const updated = await updateServiceTariff({
    kind,
    enabled: true,
    rentalCapacity,
    actorUserId,
  });
  expect(updated.ok).toBe(true);
}
