import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getUserBikeState } from "@/lib/bike-services/queries";
import {
  createRentalOrder,
  createStorageOrder,
  refundServiceOrder,
  staffAcceptServicePayment,
  updateStorageBikeNote,
} from "@/lib/bike-services/service";
import { updateServiceTariff } from "@/lib/bike-services/tariffs";
import { db } from "@/lib/db/client";
import { payments, serviceOrderEvents, serviceOrders } from "@/lib/db/schema";
import { storagePrice } from "@/lib/domain/service-order/pricing";
import { RENTAL_HOLD_MS } from "@/lib/domain/service-order/rental-capacity";
import { ensurePaymentForServiceOrder } from "@/lib/payments/checkout";
import { confirmPaymentSucceeded } from "@/lib/payments/confirm-payment";
import { markServiceOrderPaid } from "@/lib/payments/mark-paid";
import { cancelUserRegistration } from "@/lib/training/registrations";
import { cancelTrainingSession } from "@/lib/training/session-service";
import {
  seedPublishedAnnouncement,
  seedRegistration,
  seedUser,
} from "./helpers/seed";
import { useIntegrationDb } from "./helpers/setup";

const run = process.env.OVAL_INTEGRATION === "1" ? describe : describe.skip;

const nov18 = new Date("2026-11-18T10:00:00+06:00");
const nov25 = new Date("2026-11-25T10:00:00+06:00");

run("bike services", () => {
  useIntegrationDb();

  it("prices storage from the start day and rejects a second open order", async () => {
    await enable("storage");
    const userId = await seedUser();
    process.env.BIKE_STORAGE_PRICE_RUB = "2000";
    const created = await createStorageOrder({
      userId,
      month: "2026-11",
      startDay: 18,
      bikeNote: "  синий шоссейник  ",
      now: nov18,
    });
    expect(created).toMatchObject({
      ok: true,
      amountCents: storagePrice({
        monthPriceCents: 200_000,
        month: "2026-11",
        startDay: 18,
      }),
    });
    if (!created.ok) return;
    expect(created.amountCents).toBe(86_700);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order).toMatchObject({
      status: "pending",
      source: "self",
      bikeNote: "синий шоссейник",
      periodMonth: "2026-11",
      amountCents: 86_700,
    });
    expect(order?.periodStartsAt?.toISOString()).toBe(
      "2026-11-17T18:00:00.000Z",
    );
    expect(order?.periodEndsAt?.toISOString()).toBe("2026-11-30T17:59:59.000Z");

    const again = await createStorageOrder({
      userId,
      month: "2026-11",
      startDay: 1,
      now: nov18,
    });
    expect(again).toMatchObject({
      ok: false,
      error: "На этот месяц заказ уже есть",
    });
  });

  it("rejects a partial next month and a disabled tariff", async () => {
    const userId = await seedUser("storage-off");
    const disabled = await createStorageOrder({
      userId,
      month: "2026-11",
      startDay: 1,
      now: nov18,
    });
    expect(disabled.ok).toBe(false);

    await enable("storage");
    const partialNext = await createStorageOrder({
      userId,
      month: "2026-12",
      startDay: 10,
      now: nov25,
    });
    expect(partialNext).toMatchObject({
      ok: false,
      error: "Следующий месяц оплачивается целиком, с 1-го",
    });
    const tooEarly = await createStorageOrder({
      userId,
      month: "2026-12",
      startDay: 1,
      now: nov18,
    });
    expect(tooEarly).toMatchObject({
      ok: false,
      error: "Следующий месяц можно оплатить с 25-го",
    });
  });

  it("fixes the rental price from env and refuses a rider who is not registered", async () => {
    await enable("rental");
    process.env.BIKE_RENTAL_PRICE_RUB = "750";
    const userId = await seedUser();
    const { sessionId } = await seedPublishedAnnouncement();
    const missing = await createRentalOrder({
      userId,
      sessionId,
      now: nov18,
    });
    expect(missing).toMatchObject({
      ok: false,
      error: "Аренда доступна только при записи на тренировку",
    });

    await seedRegistration(userId, sessionId);
    const created = await createRentalOrder({ userId, sessionId, now: nov18 });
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
    const { sessionId } = await seedPublishedAnnouncement({ capacity: 10 });
    const first = await seedUser("rental-a");
    const second = await seedUser("rental-b");
    await seedRegistration(first, sessionId);
    await seedRegistration(second, sessionId);
    const results = await Promise.all([
      createRentalOrder({ userId: first, sessionId, now: nov18 }),
      createRentalOrder({ userId: second, sessionId, now: nov18 }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)[0]?.error).toBe(
      "Велосипедов клуба не осталось",
    );
  });

  it("closes a pending rental when the registration or the session is cancelled", async () => {
    await enable("rental");
    const userId = await seedUser();
    const paidUser = await seedUser("rental-paid");
    const leftUser = await seedUser("rental-left");
    const { sessionId } = await seedPublishedAnnouncement({ capacity: 10 });
    const registrationId = await seedRegistration(userId, sessionId);
    await seedRegistration(paidUser, sessionId);
    await seedRegistration(leftUser, sessionId);
    const coach = await seedUser("coach");
    const pending = await createRentalOrder({ userId, sessionId, now: nov18 });
    const paid = await staffAcceptServicePayment({
      userId: paidUser,
      kind: "rental",
      sessionId,
      method: "cash",
      actorUserId: coach,
      now: nov18,
    });
    const stillPending = await createRentalOrder({
      userId: leftUser,
      sessionId,
      now: nov18,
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
    const userId = await seedUser();
    const coach = await seedUser("coach");
    const accepted = await staffAcceptServicePayment({
      userId,
      kind: "storage",
      month: "2026-11",
      startDay: 18,
      method: "bank_transfer",
      actorUserId: coach,
      now: nov18,
    });
    expect(accepted).toMatchObject({ ok: true, amountCents: 86_700 });
    if (!accepted.ok) return;
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.serviceOrderId, accepted.orderId));
    expect(pay).toMatchObject({
      kind: "storage",
      status: "succeeded",
      method: "bank_transfer",
      amountCents: 86_700,
    });

    const state = await getUserBikeState(userId, nov18);
    expect(state.storageOrders[0]?.view.label).toBe("Оплачено · ноябрь");

    const refund = await refundServiceOrder({
      orderId: accepted.orderId,
      actorUserId: coach,
      mode: "partial",
      lastDay: "2026-11-24",
      now: nov18,
    });
    expect(refund).toMatchObject({ ok: true, amountCents: 40_000 });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, accepted.orderId));
    expect(order).toMatchObject({
      status: "active",
      refundedAmountCents: 40_000,
    });
    expect(order?.periodEndsAt?.toISOString()).toBe("2026-11-24T17:59:59.000Z");
    const [updatedPay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, pay?.id ?? ""));
    expect(updatedPay).toMatchObject({
      status: "succeeded",
      refundedAmountCents: 40_000,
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
      now: nov18,
    });
    expect(again).toMatchObject({ ok: false, error: "Возврат недоступен" });
  });

  it("cancels lapsed pending storage and allows a new order for the same month", async () => {
    await enable("storage");
    const userId = await seedUser("lapse-storage");
    const created = await createStorageOrder({
      userId,
      month: "2026-11",
      startDay: 18,
      now: nov18,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    await db
      .update(serviceOrders)
      .set({ periodEndsAt: new Date("2026-11-20T17:59:59.000Z") })
      .where(eq(serviceOrders.id, created.orderId));
    const nov21 = new Date("2026-11-21T10:00:00+06:00");
    const again = await createStorageOrder({
      userId,
      month: "2026-11",
      startDay: 1,
      now: nov21,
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
    const userId = await seedUser("pay-gate");
    const coach = await seedUser("pay-gate-coach");
    const nov21 = new Date("2026-11-21T10:00:00+06:00");
    const lapsedStorage = await createStorageOrder({
      userId,
      month: "2026-11",
      startDay: 1,
      now: nov18,
    });
    expect(lapsedStorage.ok).toBe(true);
    if (!lapsedStorage.ok) return;
    const ensured = await ensurePaymentForServiceOrder(
      lapsedStorage.orderId,
      userId,
      nov18,
    );
    expect(ensured.ok).toBe(true);
    if (!ensured.ok || !ensured.payment) return;
    await db
      .update(serviceOrders)
      .set({ periodEndsAt: new Date("2026-11-19T17:59:59.000Z") })
      .where(eq(serviceOrders.id, lapsedStorage.orderId));
    const lapsedPay = await confirmPaymentSucceeded({
      paymentId: ensured.payment.id,
      provider: ensured.payment.provider,
      now: nov21,
    });
    expect(lapsedPay).toMatchObject({
      ok: false,
      error: "Срок оплаты хранения истёк",
    });
    const marked = await markServiceOrderPaid({
      orderId: lapsedStorage.orderId,
      method: "cash",
      actorUserId: coach,
      now: nov21,
    });
    expect(marked).toMatchObject({ ok: false });

    const { sessionId } = await seedPublishedAnnouncement({ capacity: 10 });
    const lateA = await seedUser("rental-late-a");
    const lateB = await seedUser("rental-late-b");
    await seedRegistration(lateA, sessionId);
    await seedRegistration(lateB, sessionId);
    const pendingA = await createRentalOrder({
      userId: lateA,
      sessionId,
      now: nov18,
    });
    expect(pendingA.ok).toBe(true);
    if (!pendingA.ok) return;
    await db
      .update(serviceOrders)
      .set({ createdAt: nov18 })
      .where(eq(serviceOrders.id, pendingA.orderId));
    const heldExpired = new Date(nov18.getTime() + RENTAL_HOLD_MS + 1);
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
      now: nov18,
    });
    expect(paid.ok).toBe(true);
    const cancelled = await cancelUserRegistration(
      registrationId,
      userId,
      "participant",
    );
    expect(cancelled).toMatchObject({ ok: false });
  });

  it("saves a bike note on open storage orders", async () => {
    await enable("storage");
    const userId = await seedUser();
    const created = await createStorageOrder({
      userId,
      month: "2026-11",
      startDay: 1,
      bikeNote: "синий",
      now: nov18,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const updated = await updateStorageBikeNote({
      userId,
      bikeNote: "  красный шоссейник  ",
      now: nov18,
    });
    expect(updated).toEqual({ ok: true, updated: 1 });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order?.bikeNote).toBe("красный шоссейник");
    const events = await db
      .select()
      .from(serviceOrderEvents)
      .where(eq(serviceOrderEvents.orderId, created.orderId));
    expect(events.map((event) => event.kind)).toContain("note_changed");

    const same = await updateStorageBikeNote({
      userId,
      bikeNote: "красный шоссейник",
      now: nov18,
    });
    expect(same).toEqual({ ok: true, updated: 0 });
    expect(
      await updateStorageBikeNote({
        userId: "missing-user",
        bikeNote: "x".repeat(201),
      }),
    ).toEqual({ ok: false, error: "Слишком длинная пометка" });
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
