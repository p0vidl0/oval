import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
import { setTbankFetchForTests } from "@/lib/payments/tbank/http";
import { TBANK_INIT_BUSY_MESSAGE } from "@/lib/payments/tbank/init-lock";
import { startTbankCheckout } from "@/lib/payments/tbank/start-checkout";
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
      registrationId: regId,
      trainingTitle: title,
      trainingStartsAt: defaultTrainingStartsAt,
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
      registrationId: regId,
      trainingTitle: title,
      trainingStartsAt: defaultTrainingStartsAt,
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
      registrationId: regId,
      trainingTitle: title,
      trainingStartsAt: defaultTrainingStartsAt,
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
      registrationId: regId,
      trainingTitle: title,
      trainingStartsAt: defaultTrainingStartsAt,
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
      registrationId: regId,
      trainingTitle: title,
      trainingStartsAt: defaultTrainingStartsAt,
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
});
