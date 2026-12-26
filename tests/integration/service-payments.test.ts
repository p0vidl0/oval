import { eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/webhooks/payment/[provider]/route";
import {
  findServiceOrderMergeConflicts,
  mergeUsers,
} from "@/lib/auth/merge-users";
import {
  cancelServiceOrder,
  createRentalOrder,
  createStorageOrder,
  refundServiceOrder,
  staffAcceptServicePayment,
} from "@/lib/bike-services/service";
import { updateServiceTariff } from "@/lib/bike-services/tariffs";
import { db } from "@/lib/db/client";
import { payments, serviceOrders } from "@/lib/db/schema";
import { shiftClubMonth } from "@/lib/domain/service-order/pricing";
import { ensurePaymentForServiceOrder } from "@/lib/payments/checkout";
import { confirmPaymentSucceeded } from "@/lib/payments/confirm-payment";
import { listUserPayments } from "@/lib/payments/queries";
import { setTbankFetchForTests } from "@/lib/payments/tbank/http";
import { signTbankRequest } from "@/lib/payments/tbank/token";
import {
  clubDayKey,
  currentClubMonth,
  daysAfter,
  endOfClubDay,
  integrationNow,
  partialRefundReceiptName,
  pickPartialRefundLastDay,
  STORAGE_MONTH_PRICE_CENTS,
  shiftClubDayKey,
  storageFullMonthFixture,
  storageLapsedPeriodEnd,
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

run("service payments", () => {
  useIntegrationDb();

  beforeAll(() => {
    process.env.TBANK_TERMINAL_KEY = "TestTerminal";
    process.env.TBANK_PASSWORD = "test-password";
  });

  it("confirms a service payment from pending and from failed", async () => {
    await enable("storage");
    process.env.BIKE_STORAGE_PRICE_RUB = "2000";
    const fx = storagePartialFixture();
    const userId = await seedUser();
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: fx.startDay,
      now: fx.now,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    expect(ensured.ok && ensured.payment?.amountCents).toBe(fx.amountCents);
    if (!ensured.ok || !ensured.payment) return;

    await db
      .update(payments)
      .set({ status: "failed" })
      .where(eq(payments.id, ensured.payment.id));
    const confirmed = await confirmPaymentSucceeded({
      paymentId: ensured.payment.id,
      provider: ensured.payment.provider,
    });
    expect(confirmed.ok).toBe(true);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order?.status).toBe("active");
    const listed = await listUserPayments(userId);
    expect(listed.some((row) => row.kind === "storage")).toBe(true);
  });

  it("activates storage from the mock webhook", async () => {
    await enable("storage");
    const fx = storageFullMonthFixture();
    const userId = await seedUser("wh-mock-storage");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    if (!created.ok) throw new Error("order");
    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    if (!ensured.ok || !ensured.payment) throw new Error("payment");

    const secret = process.env.PAYMENT_WEBHOOK_SECRET ?? "test-webhook-secret";
    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/mock", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          event_id: `mock-${created.orderId}`,
          payment_id: ensured.payment.id,
          status: "succeeded",
        }),
      }),
      { params: Promise.resolve({ provider: "mock" }) },
    );
    expect(res.status).toBe(200);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order?.status).toBe("active");
  });

  it("activates storage from the T-Bank webhook", async () => {
    await enable("storage");
    const fx = storageFullMonthFixture();
    const userId = await seedUser("wh-storage");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    if (!created.ok) throw new Error("order");
    process.env.PAYMENT_PROVIDER = "tbank";
    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    process.env.PAYMENT_PROVIDER = "mock";
    if (!ensured.ok || !ensured.payment) throw new Error("payment");
    await db
      .update(payments)
      .set({ externalId: "424242" })
      .where(eq(payments.id, ensured.payment.id));

    const body: Record<string, unknown> = {
      TerminalKey: "TestTerminal",
      PaymentId: "424242",
      OrderId: `${ensured.payment.id}-1`,
      Status: "CONFIRMED",
      Amount: ensured.payment.amountCents,
      Success: true,
    };
    body.Token = signTbankRequest(body, "test-password");
    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/tbank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ provider: "tbank" }) },
    );
    expect(res.status).toBe(200);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order?.status).toBe("active");
  });

  it("refunds orphan capture when webhook confirms a cancelled order", async () => {
    await enable("storage");
    const fx = storageFullMonthFixture();
    const userId = await seedUser("orphan-wh");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    if (!created.ok) throw new Error("order");
    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    if (!ensured.ok || !ensured.payment) throw new Error("payment");
    const cancelled = await cancelServiceOrder({
      orderId: created.orderId,
      actorUserId: userId,
      viewer: "participant",
      source: "user",
      now: fx.now,
    });
    expect(cancelled.ok).toBe(true);
    await db
      .update(payments)
      .set({
        provider: "tbank",
        method: "online",
        externalId: "112233445",
        metadata: { receiptEmail: "orphan@oval.local" },
      })
      .where(eq(payments.id, ensured.payment.id));

    const calls: Record<string, unknown>[] = [];
    setTbankFetchForTests(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });
    const confirmed = await confirmPaymentSucceeded({
      paymentId: ensured.payment.id,
      provider: "tbank",
      externalId: "112233445",
      source: "webhook",
      webhookDeliveryId: "wh-orphan-1",
      webhookPayload: { Status: "CONFIRMED" },
      now: fx.now,
    });
    setTbankFetchForTests(null);
    expect(confirmed).toMatchObject({
      ok: true,
      paymentId: ensured.payment.id,
    });
    expect(calls).toHaveLength(1);
    const receipt = calls[0]?.Receipt as {
      Items?: { Name?: string; Amount?: number }[];
    };
    expect(receipt.Items?.[0]?.Name).toMatch(/^Возврат: /);
    expect(calls[0]?.Amount).toBe(ensured.payment.amountCents);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, ensured.payment.id));
    expect(pay).toMatchObject({
      status: "cancelled",
      refundedAmountCents: ensured.payment.amountCents,
    });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order?.status).toBe("cancelled");
  });

  it("refunds lapsed storage capture on T-Bank webhook", async () => {
    await enable("storage");
    const fx = storageFullMonthFixture();
    const afterLapse = integrationNow();
    const lapseEnd = storageLapsedPeriodEnd();
    const userId = await seedUser("lapsed-wh");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    if (!created.ok) throw new Error("order");
    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    if (!ensured.ok || !ensured.payment) throw new Error("payment");
    await db
      .update(serviceOrders)
      .set({ periodEndsAt: lapseEnd })
      .where(eq(serviceOrders.id, created.orderId));
    await db
      .update(payments)
      .set({
        provider: "tbank",
        method: "online",
        externalId: "445566778",
        metadata: { receiptEmail: "lapsed@oval.local" },
      })
      .where(eq(payments.id, ensured.payment.id));

    setTbankFetchForTests(async () =>
      Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      }),
    );
    const confirmed = await confirmPaymentSucceeded({
      paymentId: ensured.payment.id,
      provider: "tbank",
      externalId: "445566778",
      source: "webhook",
      webhookDeliveryId: "wh-lapsed-1",
      now: afterLapse,
    });
    setTbankFetchForTests(null);
    expect(confirmed).toMatchObject({
      ok: true,
      paymentId: ensured.payment.id,
    });
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, ensured.payment.id));
    expect(pay).toMatchObject({
      status: "cancelled",
      refundedAmountCents: ensured.payment.amountCents,
    });
  });

  it("cancels orphan service payment on mock webhook", async () => {
    await enable("storage");
    const fx = storageFullMonthFixture();
    const userId = await seedUser("orphan-mock");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    if (!created.ok) throw new Error("order");
    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    if (!ensured.ok || !ensured.payment) throw new Error("payment");
    await cancelServiceOrder({
      orderId: created.orderId,
      actorUserId: userId,
      viewer: "participant",
      source: "user",
      now: fx.now,
    });

    const secret = process.env.PAYMENT_WEBHOOK_SECRET ?? "test-webhook-secret";
    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/mock", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          event_id: `mock-orphan-${created.orderId}`,
          payment_id: ensured.payment.id,
          status: "succeeded",
        }),
      }),
      { params: Promise.resolve({ provider: "mock" }) },
    );
    expect(res.status).toBe(200);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, ensured.payment.id));
    expect(pay).toMatchObject({
      status: "cancelled",
      refundedAmountCents: ensured.payment.amountCents,
    });
  });

  it("sends a partial Cancel with amount and leaves the order when Cancel fails", async () => {
    await enable("storage");
    process.env.BIKE_STORAGE_PRICE_RUB = "2000";
    const fx = storagePartialFixture();
    const userId = await seedUser("partial-bank");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: fx.startDay,
      now: fx.now,
    });
    if (!created.ok) throw new Error("order");
    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    if (!ensured.ok || !ensured.payment) throw new Error("payment");
    const [orderRow] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    if (!orderRow?.periodStartsAt || !orderRow.periodEndsAt) {
      throw new Error("order period");
    }
    const refundPlan = pickPartialRefundLastDay({
      amountCents: fx.amountCents,
      periodStartsAt: orderRow.periodStartsAt,
      periodEndsAt: orderRow.periodEndsAt,
    });

    await db
      .update(serviceOrders)
      .set({ status: "active" })
      .where(eq(serviceOrders.id, created.orderId));
    await db
      .update(payments)
      .set({
        status: "succeeded",
        provider: "tbank",
        method: "online",
        externalId: "777888999",
        metadata: { receiptEmail: "rider@oval.local" },
      })
      .where(eq(payments.id, ensured.payment.id));

    const calls: Record<string, unknown>[] = [];
    setTbankFetchForTests(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        Success: false,
        ErrorCode: "99",
        Message: "Отказ",
      });
    });
    const failed = await refundServiceOrder({
      orderId: created.orderId,
      actorUserId: userId,
      mode: "partial",
      lastDay: refundPlan.lastDay,
      now: fx.now,
    });
    expect(failed.ok).toBe(false);
    const [unchanged] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(unchanged).toMatchObject({
      status: "active",
      refundedAmountCents: 0,
    });
    expect(calls[0]?.Amount).toBe(refundPlan.amountCents);
    const receipt = calls[0]?.Receipt as {
      Items?: { Name?: string; Amount?: number }[];
    };
    expect(receipt.Items?.[0]?.Name).toBe(
      partialRefundReceiptName(refundPlan.lastDay, orderRow.periodEndsAt),
    );
    expect(receipt.Items?.[0]?.Amount).toBe(refundPlan.amountCents);

    setTbankFetchForTests(async () =>
      Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "PARTIAL_REFUNDED",
      }),
    );
    const refunded = await refundServiceOrder({
      orderId: created.orderId,
      actorUserId: userId,
      mode: "partial",
      lastDay: refundPlan.lastDay,
      now: fx.now,
    });
    expect(refunded).toMatchObject({
      ok: true,
      amountCents: refundPlan.amountCents,
    });
    setTbankFetchForTests(null);

    const again = await refundServiceOrder({
      orderId: created.orderId,
      actorUserId: userId,
      mode: "full",
      now: fx.now,
    });
    expect(again.ok).toBe(false);

    const notice: Record<string, unknown> = {
      TerminalKey: "TestTerminal",
      PaymentId: "777888999",
      OrderId: `${ensured.payment.id}-1`,
      Status: "PARTIAL_REFUNDED",
      Amount: refundPlan.amountCents,
      Success: true,
    };
    notice.Token = signTbankRequest(notice, "test-password");
    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/tbank", {
        method: "POST",
        body: JSON.stringify(notice),
      }),
      { params: Promise.resolve({ provider: "tbank" }) },
    );
    expect(res.status).toBe(200);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, created.orderId));
    expect(order).toMatchObject({
      status: "active",
      refundedAmountCents: refundPlan.amountCents,
    });
    expect(order?.periodEndsAt?.toISOString()).toBe(
      endOfClubDay(refundPlan.lastDay).toISOString(),
    );
  });

  it("sends full Cancel with receipt for online storage refund", async () => {
    await enable("storage");
    process.env.BIKE_STORAGE_PRICE_RUB = "2000";
    const fx = storageFullMonthFixture();
    const userId = await seedUser("full-bank");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    if (!created.ok) throw new Error("order");
    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    if (!ensured.ok || !ensured.payment) throw new Error("payment");
    await db
      .update(serviceOrders)
      .set({ status: "active" })
      .where(eq(serviceOrders.id, created.orderId));
    await db
      .update(payments)
      .set({
        status: "succeeded",
        provider: "tbank",
        method: "online",
        externalId: "998877665",
        metadata: { receiptEmail: "full@oval.local" },
      })
      .where(eq(payments.id, ensured.payment.id));

    const calls: Record<string, unknown>[] = [];
    setTbankFetchForTests(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });
    const refunded = await refundServiceOrder({
      orderId: created.orderId,
      actorUserId: userId,
      mode: "full",
      now: fx.now,
    });
    setTbankFetchForTests(null);
    expect(refunded.ok).toBe(true);
    expect(calls[0]?.Amount).toBe(ensured.payment.amountCents);
    const receipt = calls[0]?.Receipt as {
      Items?: { Name?: string }[];
    };
    expect(receipt.Items?.[0]?.Name).toMatch(/^Возврат: Хранение велосипеда/);
  });

  it("sends full Cancel with receipt for online rental refund", async () => {
    await enable("rental");
    process.env.BIKE_RENTAL_PRICE_RUB = "600";
    const now = integrationNow();
    const userId = await seedUser("rental-bank-full");
    const coach = await seedUser("rental-bank-coach");
    const { sessionId } = await seedPublishedAnnouncement();
    await seedRegistration(userId, sessionId);
    const pending = await createRentalOrder({ userId, sessionId, now });
    if (!pending.ok) throw new Error("order");
    const ensured = await ensurePaymentForServiceOrder(
      pending.orderId,
      userId,
      now,
    );
    if (!ensured.ok || !ensured.payment) throw new Error("payment");
    await db
      .update(serviceOrders)
      .set({ status: "active" })
      .where(eq(serviceOrders.id, pending.orderId));
    await db
      .update(payments)
      .set({
        status: "succeeded",
        provider: "tbank",
        method: "online",
        externalId: "554433221",
        metadata: { receiptEmail: "rental@oval.local" },
      })
      .where(eq(payments.id, ensured.payment.id));

    const calls: Record<string, unknown>[] = [];
    setTbankFetchForTests(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });
    const refunded = await refundServiceOrder({
      orderId: pending.orderId,
      actorUserId: coach,
      mode: "full",
      now,
    });
    setTbankFetchForTests(null);
    expect(refunded.ok).toBe(true);
    expect(calls[0]?.Amount).toBe(ensured.payment.amountCents);
    const receipt = calls[0]?.Receipt as {
      Items?: { Name?: string }[];
    };
    expect(receipt.Items?.[0]?.Name).toMatch(/^Возврат: /);
  });

  it("fully refunds a club bike paid in cash", async () => {
    await enable("rental");
    process.env.BIKE_RENTAL_PRICE_RUB = "600";
    const now = integrationNow();
    const userId = await seedUser("rental-refund");
    const coach = await seedUser("rental-coach");
    const { sessionId } = await seedPublishedAnnouncement();
    await seedRegistration(userId, sessionId);
    const accepted = await staffAcceptServicePayment({
      userId,
      kind: "rental",
      sessionId,
      method: "cash",
      actorUserId: coach,
      now,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const refunded = await refundServiceOrder({
      orderId: accepted.orderId,
      actorUserId: coach,
      mode: "full",
      now,
    });
    expect(refunded).toMatchObject({ ok: true, amountCents: 60_000 });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, accepted.orderId));
    expect(order?.status).toBe("refunded");
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.serviceOrderId, accepted.orderId));
    expect(pay).toMatchObject({
      status: "cancelled",
      refundedAmountCents: 60_000,
    });
  });

  it("merges users when only lapsed pending storage conflicts on paper", async () => {
    await enable("storage");
    const fx = storageFullMonthFixture();
    const lapseEnd = storageLapsedPeriodEnd();
    const sourceId = await seedUser("merge-lapsed-src");
    const targetId = await seedUser("merge-lapsed-tgt");
    const nov = await createStorageOrder({
      userId: sourceId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    const dec = await createStorageOrder({
      userId: targetId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    expect(nov.ok && dec.ok).toBe(true);
    if (!nov.ok || !dec.ok) return;
    await db
      .update(serviceOrders)
      .set({ periodEndsAt: lapseEnd })
      .where(inArray(serviceOrders.id, [nov.orderId, dec.orderId]));
    expect(
      await findServiceOrderMergeConflicts(sourceId, targetId),
    ).toHaveLength(0);
    await mergeUsers({
      sourceUserId: sourceId,
      targetUserId: targetId,
      performedByUserId: targetId,
      kind: "self_link",
      selfService: true,
    });
    const rows = await db
      .select()
      .from(serviceOrders)
      .where(inArray(serviceOrders.userId, [sourceId, targetId]));
    expect(rows.every((row) => row.userId === targetId)).toBe(true);
  });

  it("refuses to merge two open storage orders for the same month", async () => {
    await enable("storage");
    const fx = storageFullMonthFixture();
    const sourceId = await seedUser("merge-source-bike");
    const targetId = await seedUser("merge-target-bike");
    const month = { month: fx.month, startDay: 1 as const, now: fx.now };
    expect((await createStorageOrder({ userId: sourceId, ...month })).ok).toBe(
      true,
    );
    expect((await createStorageOrder({ userId: targetId, ...month })).ok).toBe(
      true,
    );
    expect(
      await findServiceOrderMergeConflicts(sourceId, targetId, fx.now),
    ).toHaveLength(1);
    await expect(
      mergeUsers({
        sourceUserId: sourceId,
        targetUserId: targetId,
        performedByUserId: targetId,
        kind: "self_link",
        selfService: true,
      }),
    ).rejects.toMatchObject({ code: "payment_conflict" });
    const [sourceOrder] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, sourceId));
    expect(sourceOrder?.status).toBe("pending");
  });

  it("merges users and moves open storage orders on different months", async () => {
    await enable("storage");
    const now = integrationNow();
    const openNext = whenNextMonthOpen(now);
    const sourceId = await seedUser("merge-svc-src");
    const targetId = await seedUser("merge-svc-tgt");
    const current = currentClubMonth(now);
    const next = shiftClubMonth(current, 1);
    expect(
      (
        await createStorageOrder({
          userId: sourceId,
          month: current,
          startDay: 1,
          now,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await createStorageOrder({
          userId: targetId,
          month: next,
          startDay: 1,
          now: openNext,
        })
      ).ok,
    ).toBe(true);
    await mergeUsers({
      sourceUserId: sourceId,
      targetUserId: targetId,
      performedByUserId: targetId,
      kind: "self_link",
      selfService: true,
    });
    const rows = await db
      .select()
      .from(serviceOrders)
      .where(inArray(serviceOrders.userId, [sourceId, targetId]));
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.userId === targetId)).toBe(true);
  });

  it("lets a pending order be paid after the tariff is turned off", async () => {
    await enable("storage");
    const fx = storageFullMonthFixture();
    const userId = await seedUser("pending-off");
    const created = await createStorageOrder({
      userId,
      month: fx.month,
      startDay: 1,
      now: fx.now,
    });
    if (!created.ok) throw new Error("order");
    const actor = await seedUser("tariff-off-admin");
    const disabled = await updateServiceTariff({
      kind: "storage",
      enabled: false,
      actorUserId: actor,
    });
    expect(disabled.ok).toBe(true);
    const blocked = await createStorageOrder({
      userId,
      month: shiftClubMonth(fx.month, 1),
      startDay: 1,
      now: whenNextMonthOpen(fx.now),
    });
    expect(blocked.ok).toBe(false);

    const ensured = await ensurePaymentForServiceOrder(
      created.orderId,
      userId,
      fx.now,
    );
    expect(ensured.ok).toBe(true);
    if (!ensured.ok || !ensured.payment) return;
    expect(ensured.payment.amountCents).toBe(STORAGE_MONTH_PRICE_CENTS);
  });

  it("fully refunds a paid storage order", async () => {
    await enable("storage");
    const fx = storagePartialFixture();
    const userId = await seedUser("storage-full-ref");
    const coach = await seedUser("coach-sfr");
    const accepted = await staffAcceptServicePayment({
      userId,
      kind: "storage",
      month: fx.month,
      startDay: fx.startDay,
      method: "cash",
      actorUserId: coach,
      now: fx.now,
    });
    if (!accepted.ok) throw new Error("order");
    const refunded = await refundServiceOrder({
      orderId: accepted.orderId,
      actorUserId: coach,
      mode: "full",
      now: fx.now,
    });
    expect(refunded).toMatchObject({ ok: true, amountCents: fx.amountCents });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, accepted.orderId));
    expect(order?.status).toBe("refunded");
  });
});

async function enable(kind: "storage" | "rental") {
  const actorUserId = await seedUser("tariff-admin");
  const updated = await updateServiceTariff({
    kind,
    enabled: true,
    actorUserId,
  });
  expect(updated.ok).toBe(true);
}
