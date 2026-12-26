import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/webhooks/payment/[provider]/route";
import { db } from "@/lib/db/client";
import { payments, registrations } from "@/lib/db/schema";
import { setTbankFetchForTests } from "@/lib/payments/tbank/http";
import { signTbankRequest } from "@/lib/payments/tbank/token";
import {
  seedPendingPayment,
  seedPublishedAnnouncement,
  seedRegistration,
  seedUser,
} from "./helpers/seed";
import { useIntegrationDb } from "./helpers/setup";

const run = process.env.OVAL_INTEGRATION === "1" ? describe : describe.skip;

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

run("tbank payment webhook", () => {
  useIntegrationDb();

  beforeAll(() => {
    process.env.TBANK_TERMINAL_KEY = "TestTerminal";
    process.env.TBANK_PASSWORD = "test-password";
    process.env.PAYMENT_PROVIDER = "tbank";
  });

  it("confirms payment with CONFIRMED and returns OK", async () => {
    const userId = await seedUser("tbank-wh-user");
    const { sessionId } = await seedPublishedAnnouncement({ priceCents: 7000 });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 7000, "tbank");
    await db
      .update(payments)
      .set({ externalId: "999888777" })
      .where(eq(payments.id, paymentId));
    const orderId = `${paymentId}-1`;

    const body = tbankNotification({
      paymentId: "999888777",
      orderId,
      status: "CONFIRMED",
      amount: 7000,
    });
    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/tbank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ provider: "tbank" }) },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("OK");

    const reg = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg[0]?.paymentState).toBe("paid");
  });

  it("marks failed on REJECTED", async () => {
    const userId = await seedUser("tbank-reject");
    const { sessionId } = await seedPublishedAnnouncement({ priceCents: 5000 });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 5000, "tbank");
    const orderId = `${paymentId}-1`;
    const body = tbankNotification({
      paymentId: "111222333",
      orderId,
      status: "REJECTED",
      amount: 5000,
    });
    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/tbank", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ provider: "tbank" }) },
    );
    expect(await res.text()).toBe("OK");
    const pay = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay[0]?.status).toBe("failed");
  });

  it("REFUNDED webhook closes registration", async () => {
    const userId = await seedUser("tbank-wh-refund");
    const { sessionId } = await seedPublishedAnnouncement({ priceCents: 4000 });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 4000, "tbank");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        externalId: "888777666",
        method: "online",
      })
      .where(eq(payments.id, paymentId));
    await db
      .update(registrations)
      .set({ paymentState: "paid" })
      .where(eq(registrations.id, regId));

    const body = tbankNotification({
      paymentId: "888777666",
      orderId: `${paymentId}-1`,
      status: "REFUNDED",
      amount: 4000,
    });
    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/tbank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ provider: "tbank" }) },
    );
    expect(await res.text()).toBe("OK");
    const reg = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg[0]?.paymentState).toBe("refunded");
  });

  it("ignores CONFIRMED when Success is false", async () => {
    const userId = await seedUser("tbank-wh-success-false");
    const { sessionId } = await seedPublishedAnnouncement({ priceCents: 3000 });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 3000, "tbank");
    const body = tbankNotification({
      paymentId: "777666555",
      orderId: `${paymentId}-1`,
      status: "CONFIRMED",
      amount: 3000,
    });
    body.Success = false;
    body.Token = (await import("@/lib/payments/tbank/token")).signTbankRequest(
      body,
      "test-password",
    );

    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/tbank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ provider: "tbank" }) },
    );
    expect(await res.text()).toBe("OK");
    const reg = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg[0]?.paymentState).toBe("due");
  });

  it("refund via admin calls Cancel before DB", async () => {
    const userId = await seedUser("tbank-refund");
    const { sessionId } = await seedPublishedAnnouncement({ priceCents: 3000 });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 3000, "tbank");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        externalId: "555666777",
        method: "online",
      })
      .where(eq(payments.id, paymentId));
    await db
      .update(registrations)
      .set({ paymentState: "paid" })
      .where(eq(registrations.id, regId));

    const cancelBodies: Record<string, unknown>[] = [];
    setTbankFetchForTests(async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      cancelBodies.push(payload);
      return new Response(
        JSON.stringify({
          Success: true,
          ErrorCode: "0",
          Status: "REFUNDED",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const { refundRegistration } = await import(
      "@/lib/training/session-service"
    );
    await refundRegistration({ registrationId: regId, actorUserId: userId });
    expect(cancelBodies).toHaveLength(1);
    expect(cancelBodies[0]?.PaymentId).toBe("555666777");
    expect(cancelBodies[0]?.Amount).toBe(3000);
    const receipt = cancelBodies[0]?.Receipt as {
      Items?: { Name?: string }[];
    };
    expect(receipt?.Items?.[0]?.Name).toMatch(/^Возврат: /);
    const reg = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg[0]?.paymentState).toBe("refunded");
    setTbankFetchForTests(null);
  });

  it("does not mark refund when Cancel fails", async () => {
    const userId = await seedUser("tbank-refund-fail");
    const { sessionId } = await seedPublishedAnnouncement({ priceCents: 3000 });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 3000, "tbank");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        externalId: "444555666",
        method: "online",
      })
      .where(eq(payments.id, paymentId));
    await db
      .update(registrations)
      .set({ paymentState: "paid" })
      .where(eq(registrations.id, regId));

    setTbankFetchForTests(async () =>
      Response.json({
        Success: false,
        ErrorCode: "99",
        Message: "Отказ",
      }),
    );
    const { refundRegistration } = await import(
      "@/lib/training/session-service"
    );
    await expect(
      refundRegistration({ registrationId: regId, actorUserId: userId }),
    ).rejects.toThrow();
    const reg = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg[0]?.paymentState).toBe("paid");
    setTbankFetchForTests(null);
  });

  it("reverses CONFIRMED when the amount no longer matches", async () => {
    const userId = await seedUser("tbank-wh-mismatch");
    const { sessionId } = await seedPublishedAnnouncement({ priceCents: 5000 });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 11_000, "tbank");
    await db
      .update(payments)
      .set({
        amountCents: 11_000,
        metadata: { staleTbankPaymentIds: ["12121212"] },
      })
      .where(eq(payments.id, paymentId));

    const cancelIds: string[] = [];
    setTbankFetchForTests(async (url, init) => {
      if (String(url).endsWith("/Cancel")) {
        const body = JSON.parse(String(init?.body)) as { PaymentId?: string };
        if (body.PaymentId) cancelIds.push(body.PaymentId);
        return Response.json({ Success: true, ErrorCode: "0" });
      }
      return Response.json({ Success: false, ErrorCode: "99" });
    });

    const body = tbankNotification({
      paymentId: "12121212",
      orderId: `${paymentId}-1`,
      status: "CONFIRMED",
      amount: 5000,
    });
    const res = await POST(
      new Request("http://localhost/api/webhooks/payment/tbank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ provider: "tbank" }) },
    );
    setTbankFetchForTests(null);
    expect(await res.text()).toBe("OK");
    expect(cancelIds).toEqual(["12121212"]);
    const reg = await db
      .select()
      .from(registrations)
      .where(eq(registrations.id, regId));
    expect(reg[0]?.paymentState).toBe("due");
    const pay = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay[0]?.status).toBe("pending");
    void sessionId;
  });
});
