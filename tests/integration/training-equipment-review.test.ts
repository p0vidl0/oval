import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/webhooks/payment/[provider]/route";
import { updateServiceTariff } from "@/lib/bike-services/tariffs";
import { db } from "@/lib/db/client";
import {
  payments,
  paymentWebhookDeliveries,
  registrations,
  serviceOrders,
  user,
} from "@/lib/db/schema";
import { ensurePaymentForRegistration } from "@/lib/payments/checkout";
import { confirmPaymentSucceeded } from "@/lib/payments/confirm-payment";
import { markRegistrationPaid } from "@/lib/payments/mark-paid";
import { paymentPurpose } from "@/lib/payments/purpose";
import { setTbankFetchForTests } from "@/lib/payments/tbank/http";
import { TBANK_INIT_BUSY_MESSAGE } from "@/lib/payments/tbank/init-lock";
import { closeStaleTbankCheckouts } from "@/lib/payments/tbank/stale-checkout";
import { startTbankCheckout } from "@/lib/payments/tbank/start-checkout";
import { signTbankRequest } from "@/lib/payments/tbank/token";
import { applyTrainingCheckoutChoice } from "@/lib/payments/training-equipment-checkout";
import { cancelUserRegistration } from "@/lib/training/registrations";
import {
  refundAllPaid,
  refundRegistration,
  transferRegistration,
} from "@/lib/training/session-service";
import {
  seedPendingPayment,
  seedPublishedAnnouncement,
  seedRegistration,
  seedUser,
} from "./helpers/seed";
import { useIntegrationDb } from "./helpers/setup";

const auth = vi.hoisted(() => ({
  current: null as null | { user: { id: string; role: string; name: string } },
}));

vi.mock("@/lib/auth/session", () => ({
  getServerSession: vi.fn(async () => auth.current),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect ${url}`);
  }),
}));

const run = process.env.OVAL_INTEGRATION === "1" ? describe : describe.skip;

async function enableRentalTariff(capacity = 2) {
  const admin = await seedUser(
    `review-tariff-${crypto.randomUUID().slice(0, 8)}`,
  );
  await updateServiceTariff({
    kind: "rental",
    enabled: true,
    rentalCapacity: capacity,
    actorUserId: admin,
  });
}

function enableTbank() {
  process.env.TBANK_TERMINAL_KEY = "TestTerminal";
  process.env.TBANK_PASSWORD = "test-password";
  process.env.PAYMENT_PROVIDER = "tbank";
  process.env.BETTER_AUTH_URL = "https://velodrom55.ru";
}

function tbankNotification(params: {
  paymentId: string;
  orderId: string;
  status: string;
  amount: number;
}) {
  const body: Record<string, unknown> = {
    TerminalKey: "TestTerminal",
    PaymentId: params.paymentId,
    OrderId: params.orderId,
    Status: params.status,
    Amount: params.amount,
    Success: params.status === "CONFIRMED",
  };
  body.Token = signTbankRequest(body, "test-password");
  return body;
}

async function postTbank(body: Record<string, unknown>) {
  return POST(
    new Request("http://localhost/api/webhooks/payment/tbank", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ provider: "tbank" }) },
  );
}

async function payTraining(params: {
  userId: string;
  registrationId: string;
  withEquipment: boolean;
  delivery: string;
}) {
  await ensurePaymentForRegistration(params.registrationId, params.userId);
  expect(
    (
      await applyTrainingCheckoutChoice({
        registrationId: params.registrationId,
        userId: params.userId,
        withEquipment: params.withEquipment,
      })
    ).ok,
  ).toBe(true);
  const [pay] = await db
    .select()
    .from(payments)
    .where(eq(payments.registrationId, params.registrationId));
  if (!pay) throw new Error("payment");
  await confirmPaymentSucceeded({
    paymentId: pay.id,
    provider: pay.provider,
    webhookDeliveryId: params.delivery,
    source: "admin_mock",
  });
  return pay;
}

run("training equipment review fixes", () => {
  useIntegrationDb();

  beforeEach(async () => {
    process.env.PAYMENT_PROVIDER = "mock";
    auth.current = null;
    await enableRentalTariff(2);
  });

  afterEach(() => {
    process.env.PAYMENT_PROVIDER = "mock";
    setTbankFetchForTests(null);
  });

  it("reverses a replaced bank form after the checkout option changes", async () => {
    enableTbank();
    const userId = await seedUser("review-stale-form");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 50_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 50_000, "tbank");
    const ordinary = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: false,
    });
    if (!ordinary.ok) throw new Error(ordinary.error);

    const cancelIds: string[] = [];
    setTbankFetchForTests(async (url, init) => {
      const path = String(url);
      if (path.endsWith("/Init")) {
        return Response.json({
          Success: true,
          ErrorCode: "0",
          PaymentId: "881001",
          PaymentURL: "https://pay.test/ordinary",
          Status: "NEW",
        });
      }
      if (path.endsWith("/Cancel")) {
        const body = JSON.parse(String(init?.body)) as { PaymentId?: string };
        if (body.PaymentId) cancelIds.push(body.PaymentId);
        return Response.json({ Success: true, ErrorCode: "0" });
      }
      return Response.json({ Success: false, ErrorCode: "99" });
    });

    const started = await startTbankCheckout({
      paymentId,
      purpose: ordinary.purpose,
      amountCents: ordinary.amountCents,
      receiptContact: { email: "pay@test.example" },
      checkoutSignature: ordinary.checkoutSignature,
    });
    expect(started.ok).toBe(true);

    const bundled = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    if (!bundled.ok) throw new Error(bundled.error);
    await closeStaleTbankCheckouts(paymentId);
    expect(cancelIds).toContain("881001");

    const res = await postTbank(
      tbankNotification({
        paymentId: "881001",
        orderId: `${paymentId}-1`,
        status: "CONFIRMED",
        amount: 50_000,
      }),
    );
    expect(await res.text()).toBe("OK");
    expect(cancelIds.filter((id) => id === "881001").length).toBeGreaterThan(1);
    const [reg] = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg?.paymentState).toBe("due");
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay?.status).toBe("pending");
    void sessionId;
  });

  it("refunds a bundle capture after the registration was cancelled", async () => {
    enableTbank();
    const userId = await seedUser("review-cancel-capture");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    const applied = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    if (!applied.ok) throw new Error(applied.error);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    if (!pay) throw new Error("payment");
    await db
      .update(payments)
      .set({
        provider: "tbank",
        method: "online",
        externalId: "882001",
        metadata: {
          ...(pay.metadata ?? {}),
          receiptEmail: "pay@test.example",
        },
      })
      .where(eq(payments.id, pay.id));

    const cancelled = await cancelUserRegistration(
      regId,
      userId,
      "participant",
    );
    expect(cancelled.ok).toBe(true);

    const cancelCalls: Record<string, unknown>[] = [];
    setTbankFetchForTests(async (_url, init) => {
      cancelCalls.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });
    const confirmed = await confirmPaymentSucceeded({
      paymentId: pay.id,
      provider: "tbank",
      externalId: "882001",
      source: "webhook",
      webhookDeliveryId: "review-cancel-1",
    });
    expect(confirmed.ok).toBe(true);
    expect(cancelCalls).toHaveLength(1);
    expect(cancelCalls[0]?.Amount).toBe(applied.amountCents);
    const [afterPay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, pay.id));
    expect(afterPay?.status).toBe("cancelled");
    const [reg] = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg?.status).toBe("cancelled");
    expect(reg?.paymentState).toBe("due");
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order?.status).toBe("cancelled");
    void sessionId;
  });

  it("refunds the original purchase after transfer onto an unpaid target", async () => {
    const userId = await seedUser("review-transfer-reuse");
    const coach = await seedUser("review-transfer-reuse-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From reuse",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To reuse",
    });
    const fromReg = await seedRegistration(userId, from.sessionId);
    const sourcePay = await payTraining({
      userId,
      registrationId: fromReg,
      withEquipment: true,
      delivery: `reuse-src-${Date.now()}`,
    });
    const toReg = await seedRegistration(userId, to.sessionId);
    await ensurePaymentForRegistration(toReg, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: toReg,
          userId,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    await transferRegistration({
      registrationId: fromReg,
      targetSessionId: to.sessionId,
      actorUserId: coach,
    });
    await refundRegistration({
      registrationId: toReg,
      actorUserId: coach,
    });
    const [paid] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, sourcePay.id));
    expect(paid?.status).toBe("cancelled");
    const orders = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(orders.some((row) => row.status === "refunded")).toBe(true);
    const [dest] = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, toReg));
    expect(dest?.paymentState).toBe("refunded");
  });

  it("refunds the original purchase after a repeat transfer", async () => {
    const userId = await seedUser("review-transfer-repeat");
    const coach = await seedUser("review-transfer-repeat-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From repeat",
    });
    const mid = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "Mid repeat",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To repeat",
    });
    const fromReg = await seedRegistration(userId, from.sessionId);
    const sourcePay = await payTraining({
      userId,
      registrationId: fromReg,
      withEquipment: true,
      delivery: `repeat-src-${Date.now()}`,
    });
    await transferRegistration({
      registrationId: fromReg,
      targetSessionId: mid.sessionId,
      actorUserId: coach,
    });
    const [midReg] = await db
      .select()
      .from(registrations)
      .where(
        and(
          eq(registrations.userId, userId),
          eq(registrations.trainingSessionId, mid.sessionId),
        ),
      );
    if (!midReg) throw new Error("mid registration");
    await transferRegistration({
      registrationId: midReg.id,
      targetSessionId: to.sessionId,
      actorUserId: coach,
    });
    const [dest] = await db
      .select()
      .from(registrations)
      .where(
        and(
          eq(registrations.userId, userId),
          eq(registrations.trainingSessionId, to.sessionId),
        ),
      );
    if (!dest) throw new Error("dest registration");
    await refundRegistration({
      registrationId: dest.id,
      actorUserId: coach,
    });
    const [paid] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, sourcePay.id));
    expect(paid?.status).toBe("cancelled");
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order?.status).toBe("refunded");
  });

  it("rejects Init for a stale amount and blocks a second option while Init is in flight", async () => {
    enableTbank();
    const userId = await seedUser("review-overlap-checkout");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 50_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 50_000, "tbank");
    const ordinary = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: false,
    });
    if (!ordinary.ok) throw new Error(ordinary.error);

    let releaseInit: (() => void) | undefined;
    const initGate = new Promise<void>((resolve) => {
      releaseInit = resolve;
    });
    setTbankFetchForTests(async (url) => {
      if (String(url).endsWith("/Init")) {
        await initGate;
        return Response.json({
          Success: true,
          ErrorCode: "0",
          PaymentId: "883001",
          PaymentURL: "https://pay.test/overlap",
          Status: "NEW",
        });
      }
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "CANCELED",
      });
    });

    const first = startTbankCheckout({
      paymentId,
      purpose: ordinary.purpose,
      amountCents: ordinary.amountCents,
      receiptContact: { email: "pay@test.example" },
      checkoutSignature: ordinary.checkoutSignature,
    });
    await new Promise((r) => setTimeout(r, 50));
    const blocked = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    expect(blocked).toMatchObject({
      ok: false,
      error: TBANK_INIT_BUSY_MESSAGE,
    });
    releaseInit?.();
    expect((await first).ok).toBe(true);

    const bundled = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    if (!bundled.ok) throw new Error(bundled.error);
    const stale = await startTbankCheckout({
      paymentId,
      purpose: ordinary.purpose,
      amountCents: ordinary.amountCents,
      receiptContact: { email: "pay@test.example" },
      checkoutSignature: ordinary.checkoutSignature,
    });
    expect(stale.ok).toBe(false);
    void sessionId;
  });

  it("lets concurrent bundle checkouts finish without stalling", async () => {
    await enableRentalTariff(8);
    const session = await seedPublishedAnnouncement({
      priceCents: 40_000,
      capacity: 8,
    });
    const users = await Promise.all(
      Array.from({ length: 6 }, (_, i) => seedUser(`review-pool-${i}`)),
    );
    const results = await Promise.all(
      users.map(async (userId) => {
        const regId = await seedRegistration(userId, session.sessionId);
        await ensurePaymentForRegistration(regId, userId);
        return applyTrainingCheckoutChoice({
          registrationId: regId,
          userId,
          withEquipment: true,
        });
      }),
    );
    expect(results.every((row) => row.ok)).toBe(true);
    const orders = await db.select().from(serviceOrders);
    expect(orders.filter((row) => row.status === "pending")).toHaveLength(6);
  });

  it("does not reserve equipment when checkout has no receipt contact", async () => {
    enableTbank();
    const userId = await seedUser("review-no-contact");
    await db
      .update(user)
      .set({ email: null, phoneNumber: null })
      .where(eq(user.id, userId));
    auth.current = { user: { id: userId, role: "user", name: userId } };
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    const { beginOnlinePaymentAction } = await import(
      "@/lib/payments/checkout-actions"
    );
    const form = new FormData();
    form.set("registration_id", regId);
    form.set("with_equipment", "1");
    const result = await beginOnlinePaymentAction(form);
    expect(result.ok).toBe(false);
    const orders = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(orders).toHaveLength(0);
    void sessionId;
  });

  it("refuses a transfer when the target already holds the last equipment seat", async () => {
    await enableRentalTariff(1);
    const userId = await seedUser("review-transfer-seat");
    const holder = await seedUser("review-transfer-holder");
    const coach = await seedUser("review-transfer-seat-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From seat",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To seat",
    });
    const fromReg = await seedRegistration(userId, from.sessionId);
    await payTraining({
      userId,
      registrationId: fromReg,
      withEquipment: true,
      delivery: `seat-src-${Date.now()}`,
    });
    const holderReg = await seedRegistration(holder, to.sessionId);
    await payTraining({
      userId: holder,
      registrationId: holderReg,
      withEquipment: true,
      delivery: `seat-holder-${Date.now()}`,
    });
    await expect(
      transferRegistration({
        registrationId: fromReg,
        targetSessionId: to.sessionId,
        actorUserId: coach,
      }),
    ).rejects.toThrow(/Велосипедов клуба не осталось/);
  });

  it("does not reopen a payment cancelled by transfer during Init", async () => {
    enableTbank();
    const userId = await seedUser("review-init-transfer");
    const coach = await seedUser("review-init-transfer-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From init",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To init",
    });
    const fromReg = await seedRegistration(userId, from.sessionId);
    await payTraining({
      userId,
      registrationId: fromReg,
      withEquipment: false,
      delivery: `init-src-${Date.now()}`,
    });
    const toReg = await seedRegistration(userId, to.sessionId);
    const toPay = await seedPendingPayment(userId, toReg, 40_000, "tbank");

    let releaseInit: (() => void) | undefined;
    const initGate = new Promise<void>((resolve) => {
      releaseInit = resolve;
    });
    const cancelIds: string[] = [];
    setTbankFetchForTests(async (url, init) => {
      const path = String(url);
      if (path.endsWith("/Init")) {
        await initGate;
        return Response.json({
          Success: true,
          ErrorCode: "0",
          PaymentId: "884001",
          PaymentURL: "https://pay.test/init-transfer",
          Status: "NEW",
        });
      }
      if (path.endsWith("/Cancel")) {
        const body = JSON.parse(String(init?.body)) as { PaymentId?: string };
        if (body.PaymentId) cancelIds.push(body.PaymentId);
        return Response.json({
          Success: true,
          ErrorCode: "0",
          Status: "CANCELED",
        });
      }
      return Response.json({ Success: false, ErrorCode: "99" });
    });

    const started = startTbankCheckout({
      paymentId: toPay,
      purpose: paymentPurpose({
        kind: "training",
        registrationId: toReg,
        session: {
          id: to.sessionId,
          title: "To init",
          startsAt: new Date("2027-01-15T18:00:00.000Z"),
        },
      }),
      amountCents: 40_000,
      receiptContact: { email: "pay@test.example" },
    });
    await new Promise((r) => setTimeout(r, 50));
    await transferRegistration({
      registrationId: fromReg,
      targetSessionId: to.sessionId,
      actorUserId: coach,
    });
    releaseInit?.();
    expect((await started).ok).toBe(false);
    const [row] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, toPay));
    expect(row?.status).toBe("cancelled");
    expect(cancelIds).toContain("884001");
  });

  it("does not refund the bank for a moved registration", async () => {
    enableTbank();
    const userId = await seedUser("review-stale-refund");
    const coach = await seedUser("review-stale-refund-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From stale",
    });
    const mid = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "Mid stale",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To stale",
    });
    const regId = await seedRegistration(userId, from.sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "tbank");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        externalId: "885001",
        method: "online",
      })
      .where(eq(payments.id, paymentId));
    await db
      .update(registrations)
      .set({ paymentState: "paid" })
      .where(eq(registrations.id, regId));
    await transferRegistration({
      registrationId: regId,
      targetSessionId: mid.sessionId,
      actorUserId: coach,
    });
    const [midReg] = await db
      .select()
      .from(registrations)
      .where(
        and(
          eq(registrations.userId, userId),
          eq(registrations.trainingSessionId, mid.sessionId),
        ),
      );
    if (!midReg) throw new Error("mid registration");
    await transferRegistration({
      registrationId: midReg.id,
      targetSessionId: to.sessionId,
      actorUserId: coach,
    });
    let cancelCalls = 0;
    setTbankFetchForTests(async () => {
      cancelCalls += 1;
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });
    await expect(
      refundRegistration({
        registrationId: midReg.id,
        actorUserId: coach,
      }),
    ).rejects.toThrow(/оплаченной записи/);
    expect(cancelCalls).toBe(0);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay?.status).toBe("succeeded");
  });

  it("cancels destination pending equipment when transferring training without rental", async () => {
    const userId = await seedUser("review-strand-pending");
    const coach = await seedUser("review-strand-pending-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From strand",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To strand",
    });
    const fromReg = await seedRegistration(userId, from.sessionId);
    await payTraining({
      userId,
      registrationId: fromReg,
      withEquipment: false,
      delivery: `strand-src-${Date.now()}`,
    });
    const toReg = await seedRegistration(userId, to.sessionId);
    await ensurePaymentForRegistration(toReg, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: toReg,
          userId,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    await transferRegistration({
      registrationId: fromReg,
      targetSessionId: to.sessionId,
      actorUserId: coach,
    });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order?.status).toBe("cancelled");
    const [destPay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, toReg));
    expect(destPay?.status).toBe("cancelled");
  });

  it("keeps the refund claim when a second refund fails", async () => {
    enableTbank();
    const userId = await seedUser("review-overlap-refund");
    const coach = await seedUser("review-overlap-refund-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From overlap refund",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To overlap refund",
    });
    const regId = await seedRegistration(userId, from.sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "tbank");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        externalId: "886001",
        method: "online",
      })
      .where(eq(payments.id, paymentId));
    await db
      .update(registrations)
      .set({ paymentState: "paid" })
      .where(eq(registrations.id, regId));

    let releaseCancel: (() => void) | undefined;
    const cancelGate = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    let cancelCalls = 0;
    setTbankFetchForTests(async () => {
      cancelCalls += 1;
      if (cancelCalls === 1) await cancelGate;
      return Response.json({
        Success: false,
        ErrorCode: "99",
        Message: "Отказ",
      });
    });

    const first = refundRegistration({
      registrationId: regId,
      actorUserId: coach,
    });
    await new Promise((r) => setTimeout(r, 50));
    await expect(
      refundAllPaid({ sessionId: from.sessionId, actorUserId: coach }),
    ).rejects.toThrow(/уже выполняется/);
    await expect(
      transferRegistration({
        registrationId: regId,
        targetSessionId: to.sessionId,
        actorUserId: coach,
      }),
    ).rejects.toThrow(/возврат/);
    releaseCancel?.();
    await expect(first).rejects.toThrow();
    const [reg] = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg?.paymentState).toBe("paid");
    expect(reg?.status).toBe("active");
  });

  it("retries the webhook when the cancelled-booking refund fails", async () => {
    enableTbank();
    const userId = await seedUser("review-refund-retry");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "tbank");
    await db
      .update(payments)
      .set({ externalId: "887001", method: "online" })
      .where(eq(payments.id, paymentId));
    const cancelled = await cancelUserRegistration(
      regId,
      userId,
      "participant",
    );
    expect(cancelled.ok).toBe(true);

    let cancelCalls = 0;
    setTbankFetchForTests(async () => {
      cancelCalls += 1;
      if (cancelCalls === 1) {
        return Response.json({
          Success: false,
          ErrorCode: "99",
          Message: "Отказ",
        });
      }
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });

    const body = tbankNotification({
      paymentId: "887001",
      orderId: `${paymentId}-1`,
      status: "CONFIRMED",
      amount: 40_000,
    });
    const first = await postTbank(body);
    expect(first.status).toBe(500);
    const [afterFail] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(afterFail?.status).toBe("pending");
    expect(afterFail?.refundedAmountCents).toBe(0);
    const failedDelivery = await db
      .select()
      .from(paymentWebhookDeliveries)
      .where(eq(paymentWebhookDeliveries.id, "tbank:887001:CONFIRMED"));
    expect(failedDelivery).toHaveLength(0);

    const second = await postTbank(body);
    expect(second.status).toBe(200);
    expect(await second.text()).toBe("OK");
    expect(cancelCalls).toBe(2);
    const [afterOk] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(afterOk?.status).toBe("cancelled");
    expect(afterOk?.refundedAmountCents).toBe(40_000);
    const [reg] = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg?.status).toBe("cancelled");
    expect(reg?.paymentState).toBe("due");

    const third = await postTbank(body);
    expect(third.status).toBe(200);
    expect(await third.text()).toBe("OK");
    expect(cancelCalls).toBe(2);
    void sessionId;
  });

  it("blocks transfer while an expired refund claim is still on the payment", async () => {
    const userId = await seedUser("review-expired-claim");
    const coach = await seedUser("review-expired-claim-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From expired claim",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To expired claim",
    });
    const regId = await seedRegistration(userId, from.sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "tbank");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        externalId: "887002",
        method: "online",
        metadata: {
          refundClaimedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
          refundClaimId: "expired-claim",
        },
      })
      .where(eq(payments.id, paymentId));
    await db
      .update(registrations)
      .set({ paymentState: "paid" })
      .where(eq(registrations.id, regId));

    await expect(
      transferRegistration({
        registrationId: regId,
        targetSessionId: to.sessionId,
        actorUserId: coach,
      }),
    ).rejects.toThrow(/возврат/);
    const [reg] = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg?.status).toBe("active");
    expect(reg?.paymentState).toBe("paid");
    expect(reg?.trainingSessionId).toBe(from.sessionId);

    await db
      .update(payments)
      .set({ metadata: {} })
      .where(eq(payments.id, paymentId));
    await transferRegistration({
      registrationId: regId,
      targetSessionId: to.sessionId,
      actorUserId: coach,
    });
    const [moved] = await db
      .select()
      .from(registrations)
      .where(
        and(
          eq(registrations.userId, userId),
          eq(registrations.trainingSessionId, to.sessionId),
        ),
      );
    expect(moved?.status).toBe("active");
    expect(moved?.paymentState).toBe("paid");
  });

  it("does not record a refund when staff confirms a cancelled booking", async () => {
    enableTbank();
    const userId = await seedUser("review-staff-cancel");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "tbank");
    await db
      .update(payments)
      .set({ externalId: "887003", method: "online" })
      .where(eq(payments.id, paymentId));
    const cancelled = await cancelUserRegistration(
      regId,
      userId,
      "participant",
    );
    expect(cancelled.ok).toBe(true);

    let cancelCalls = 0;
    setTbankFetchForTests(async () => {
      cancelCalls += 1;
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });
    const confirmed = await confirmPaymentSucceeded({
      paymentId,
      provider: "tbank",
      externalId: "887003",
      source: "admin_onsite",
      method: "cash",
    });
    expect(confirmed.ok).toBe(false);
    if (confirmed.ok) throw new Error("expected staff confirm error");
    expect(confirmed.error).toMatch(/недоступна/);
    expect(cancelCalls).toBe(0);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay?.status).toBe("pending");
    expect(pay?.refundedAmountCents).toBe(0);
    const mockConfirmed = await confirmPaymentSucceeded({
      paymentId,
      provider: "tbank",
      externalId: "887003",
      source: "admin_mock",
    });
    expect(mockConfirmed.ok).toBe(false);
    expect(cancelCalls).toBe(0);
    void sessionId;
  });

  it("stores the webhook PaymentId before refunding a cancelled booking", async () => {
    enableTbank();
    const userId = await seedUser("review-persist-ext");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "tbank");
    const cancelled = await cancelUserRegistration(
      regId,
      userId,
      "participant",
    );
    expect(cancelled.ok).toBe(true);

    const cancelIds: string[] = [];
    setTbankFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { PaymentId?: string };
      if (body.PaymentId) cancelIds.push(body.PaymentId);
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });
    const res = await postTbank(
      tbankNotification({
        paymentId: "887004",
        orderId: `${paymentId}-1`,
        status: "CONFIRMED",
        amount: 40_000,
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("OK");
    expect(cancelIds).toEqual(["887004"]);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay?.externalId).toBe("887004");
    expect(pay?.status).toBe("cancelled");
    expect(pay?.refundedAmountCents).toBe(40_000);
    void sessionId;
  });

  it("does not record a refund when a cancelled booking has no bank PaymentId", async () => {
    enableTbank();
    const userId = await seedUser("review-no-bank-id");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "tbank");
    const cancelled = await cancelUserRegistration(
      regId,
      userId,
      "participant",
    );
    expect(cancelled.ok).toBe(true);

    let cancelCalls = 0;
    setTbankFetchForTests(async () => {
      cancelCalls += 1;
      return Response.json({
        Success: true,
        ErrorCode: "0",
        Status: "REFUNDED",
      });
    });
    const confirmed = await confirmPaymentSucceeded({
      paymentId,
      provider: "tbank",
      source: "webhook",
      webhookDeliveryId: "review-no-bank-id",
    });
    expect(confirmed.ok).toBe(false);
    expect(cancelCalls).toBe(0);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay?.status).toBe("pending");
    expect(pay?.refundedAmountCents).toBe(0);
    void sessionId;
  });

  it("does not record a cash refund when staff confirms a cancelled booking", async () => {
    const userId = await seedUser("review-cash-staff-cancel");
    const coach = await seedUser("review-cash-staff-coach");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "mock");
    await db
      .update(payments)
      .set({ method: "cash", externalId: null })
      .where(eq(payments.id, paymentId));
    const cancelled = await cancelUserRegistration(
      regId,
      userId,
      "participant",
    );
    expect(cancelled.ok).toBe(true);

    const confirmed = await confirmPaymentSucceeded({
      paymentId,
      provider: "mock",
      source: "admin_onsite",
      actorUserId: coach,
      method: "cash",
    });
    expect(confirmed.ok).toBe(false);
    const paid = await markRegistrationPaid({
      registrationId: regId,
      source: "admin_onsite",
      actorUserId: coach,
      method: "cash",
    });
    expect(paid.ok).toBe(false);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay?.status).toBe("pending");
    expect(pay?.refundedAmountCents).toBe(0);
    expect(pay?.metadata?.autoRefundReason).toBeUndefined();
    void sessionId;
  });

  it("does not record a refund if cash confirmation races with cancellation", async () => {
    const userId = await seedUser("review-cash-race");
    const coach = await seedUser("review-cash-race-coach");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "mock");

    await Promise.all([
      markRegistrationPaid({
        registrationId: regId,
        source: "admin_onsite",
        actorUserId: coach,
        method: "cash",
      }),
      cancelUserRegistration(regId, userId, "participant"),
    ]);

    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay?.refundedAmountCents).toBe(0);
    expect(pay?.metadata?.autoRefundReason).toBeUndefined();
    const [reg] = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    if (reg?.status === "cancelled") {
      expect(pay?.status).toBe("pending");
      expect(reg.paymentState).toBe("due");
    } else {
      expect(reg?.paymentState).toBe("paid");
      expect(pay?.status).toBe("succeeded");
    }
    void sessionId;
  });
});
