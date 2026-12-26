import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { payments, registrations } from "@/lib/db/schema";
import { paymentPurpose } from "@/lib/payments/purpose";
import { setTbankFetchForTests } from "@/lib/payments/tbank/http";
import { TBANK_INIT_BUSY_MESSAGE } from "@/lib/payments/tbank/init-lock";
import { startTbankCheckout } from "@/lib/payments/tbank/start-checkout";
import { transferRegistration } from "@/lib/training/session-service";
import {
  seedPendingPayment,
  seedPublishedAnnouncement,
  seedRegistration,
  seedUser,
} from "./helpers/seed";
import { useIntegrationDb } from "./helpers/setup";

const run = process.env.OVAL_INTEGRATION === "1" ? describe : describe.skip;

const receipt = { email: "pay@test.example" };
const defaultTrainingStartsAt = new Date("2027-01-15T18:00:00.000Z");

function trainingPurpose(registrationId: string, title: string) {
  return paymentPurpose({
    kind: "training",
    registrationId,
    session: { id: "session", title, startsAt: defaultTrainingStartsAt },
  });
}

function mockInitSuccess(paymentIdSuffix: string) {
  setTbankFetchForTests(async (url, init) => {
    const path = String(url);
    const body = JSON.parse(String(init?.body)) as { OrderId?: string };
    if (path.endsWith("/Init")) {
      return new Response(
        JSON.stringify({
          Success: true,
          ErrorCode: "0",
          PaymentId: `900${paymentIdSuffix}`,
          PaymentURL: `https://pay.test/${body.OrderId}`,
          Status: "NEW",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ Success: false, ErrorCode: "99" }), {
      status: 200,
    });
  });
}

run("tbank start checkout", () => {
  useIntegrationDb();

  beforeAll(() => {
    process.env.TBANK_TERMINAL_KEY = "TestTerminal";
    process.env.TBANK_PASSWORD = "test-password";
    process.env.PAYMENT_PROVIDER = "tbank";
    process.env.BETTER_AUTH_URL = "https://velodrom55.ru";
  });

  it("increments attempt after failed Init", async () => {
    const userId = await seedUser("tbank-init-fail");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 5000,
      title: "Оплата тест",
    });
    const title = "Оплата тест";
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 5000, "tbank");

    setTbankFetchForTests(async () =>
      Response.json({
        Success: false,
        ErrorCode: "999",
        Message: "Ошибка терминала",
      }),
    );

    const first = await startTbankCheckout({
      paymentId,
      purpose: trainingPurpose(regId, title),
      amountCents: 5000,
      receiptContact: receipt,
    });
    expect(first.ok).toBe(false);

    const row1 = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(row1[0]?.metadata?.tbankAttempt).toBe(1);
    expect(row1[0]?.metadata?.tbankLastInitError).toBeTruthy();

    mockInitSuccess("001");
    const second = await startTbankCheckout({
      paymentId,
      purpose: trainingPurpose(regId, title),
      amountCents: 5000,
      receiptContact: receipt,
    });
    expect(second.ok).toBe(true);

    const row2 = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(row2[0]?.metadata?.tbankAttempt).toBe(2);
    expect(row2[0]?.metadata?.tbankOrderId).toBe(`${paymentId}-2`);
    setTbankFetchForTests(null);
  });

  it("reuses PaymentURL without second Init", async () => {
    const userId = await seedUser("tbank-init-reuse");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 6000,
      title: "Повтор оплаты",
    });
    const title = "Повтор оплаты";
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 6000, "tbank");

    let initCalls = 0;
    setTbankFetchForTests(async (url, init) => {
      if (!String(url).endsWith("/Init")) {
        return Response.json({ Success: false, ErrorCode: "99" });
      }
      initCalls += 1;
      const body = JSON.parse(String(init?.body)) as { OrderId?: string };
      return Response.json({
        Success: true,
        ErrorCode: "0",
        PaymentId: "900111222",
        PaymentURL: `https://pay.test/${body.OrderId}`,
        Status: "NEW",
      });
    });

    const params = {
      paymentId,
      purpose: trainingPurpose(regId, title),
      amountCents: 6000,
      receiptContact: receipt,
    };

    const first = await startTbankCheckout(params);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.paymentUrl).toBe(`https://pay.test/${paymentId}-1`);
    }
    expect(initCalls).toBe(1);

    const second = await startTbankCheckout(params);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.paymentUrl).toBe(`https://pay.test/${paymentId}-1`);
    }
    expect(initCalls).toBe(1);
    setTbankFetchForTests(null);
  });

  it("rejects parallel Init while in flight", async () => {
    const userId = await seedUser("tbank-init-busy");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 7000,
      title: "Параллельный init",
    });
    const title = "Параллельный init";
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 7000, "tbank");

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
          PaymentId: "900002",
          PaymentURL: "https://pay.test/parallel",
          Status: "NEW",
        });
      }
      return Response.json({ Success: false, ErrorCode: "99" });
    });

    const params = {
      paymentId,
      purpose: trainingPurpose(regId, title),
      amountCents: 7000,
      receiptContact: receipt,
    };

    const first = startTbankCheckout(params);
    await new Promise((r) => setTimeout(r, 50));
    const second = await startTbankCheckout(params);
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error).toBe(TBANK_INIT_BUSY_MESSAGE);
    }

    releaseInit?.();
    const firstResult = await first;
    expect(firstResult.ok).toBe(true);
    setTbankFetchForTests(null);
  });

  it("starts new Init after terminal failure", async () => {
    const userId = await seedUser("tbank-init-after-fail");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 8000,
      title: "После отказа",
    });
    const title = "После отказа";
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 8000, "tbank");
    await db
      .update(payments)
      .set({
        status: "failed",
        externalId: null,
        metadata: { tbankAttempt: 1, tbankStatus: "REJECTED" },
      })
      .where(eq(payments.id, paymentId));

    mockInitSuccess("fail-retry");
    const result = await startTbankCheckout({
      paymentId,
      purpose: trainingPurpose(regId, title),
      amountCents: 8000,
      receiptContact: receipt,
    });
    expect(result.ok).toBe(true);

    const row = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(row[0]?.status).toBe("pending");
    expect(row[0]?.metadata?.tbankAttempt).toBe(2);
    expect(row[0]?.metadata?.tbankOrderId).toBe(`${paymentId}-2`);
    setTbankFetchForTests(null);
  });

  it("does not start Init for a cancelled payment", async () => {
    const userId = await seedUser("tbank-init-cancelled");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 9000,
      title: "Отменённый платёж",
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 9000, "tbank");
    await db
      .update(payments)
      .set({ status: "cancelled", externalId: null })
      .where(eq(payments.id, paymentId));

    let initCalls = 0;
    setTbankFetchForTests(async (url) => {
      if (String(url).endsWith("/Init")) initCalls += 1;
      return Response.json({ Success: false, ErrorCode: "99" });
    });
    const result = await startTbankCheckout({
      paymentId,
      purpose: trainingPurpose(regId, "Отменённый платёж"),
      amountCents: 9000,
      receiptContact: receipt,
    });
    setTbankFetchForTests(null);
    expect(result.ok).toBe(false);
    expect(initCalls).toBe(0);
    const [row] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(row?.status).toBe("cancelled");
  });

  it("does not reopen a payment cancelled by transfer during Init", async () => {
    const userId = await seedUser("tbank-init-transfer");
    const coach = await seedUser("tbank-init-transfer-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 9000,
      title: "From init transfer",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 9000,
      title: "To init transfer",
    });
    const fromReg = await seedRegistration(userId, from.sessionId);
    const fromPay = await seedPendingPayment(userId, fromReg, 9000, "tbank");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        externalId: "900555",
        method: "online",
      })
      .where(eq(payments.id, fromPay));
    await db
      .update(registrations)
      .set({ paymentState: "paid" })
      .where(eq(registrations.id, fromReg));
    const toReg = await seedRegistration(userId, to.sessionId);
    const toPay = await seedPendingPayment(userId, toReg, 9000, "tbank");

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
          PaymentId: "900777",
          PaymentURL: "https://pay.test/transfer-race",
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
      purpose: trainingPurpose(toReg, "To init transfer"),
      amountCents: 9000,
      receiptContact: receipt,
    });
    await new Promise((r) => setTimeout(r, 50));
    await transferRegistration({
      registrationId: fromReg,
      targetSessionId: to.sessionId,
      actorUserId: coach,
    });
    releaseInit?.();
    const result = await started;
    setTbankFetchForTests(null);
    expect(result.ok).toBe(false);
    const [row] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, toPay));
    expect(row?.status).toBe("cancelled");
    expect(row?.externalId).toBeNull();
    expect(cancelIds).toContain("900777");
  });
});
