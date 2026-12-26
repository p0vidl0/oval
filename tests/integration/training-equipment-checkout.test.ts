import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cancelServiceOrder,
  createRentalOrder,
  refundServiceOrder,
} from "@/lib/bike-services/service";
import { updateServiceTariff } from "@/lib/bike-services/tariffs";
import { readBikeRentalPriceCents } from "@/lib/config/bike-services";
import { db } from "@/lib/db/client";
import { payments, registrations, serviceOrders } from "@/lib/db/schema";
import {
  ensurePaymentForRegistration,
  ensurePaymentForServiceOrder,
} from "@/lib/payments/checkout";
import { confirmPaymentSucceeded } from "@/lib/payments/confirm-payment";
import {
  markRegistrationPaid,
  markServiceOrderPaid,
} from "@/lib/payments/mark-paid";
import { paymentPurpose } from "@/lib/payments/purpose";
import { buildTrainingRefundReceipt } from "@/lib/payments/reverse-capture";
import { setTbankFetchForTests } from "@/lib/payments/tbank/http";
import { startTbankCheckout } from "@/lib/payments/tbank/start-checkout";
import {
  applyTrainingCheckoutChoice,
  isEquipmentOrderBundledWithTrainingPayment,
} from "@/lib/payments/training-equipment-checkout";
import { trainingCheckoutSignature } from "@/lib/payments/training-equipment-metadata";
import {
  refundRegistration,
  transferRegistration,
} from "@/lib/training/session-service";
import { setBikeRentalOfferEnabled } from "@/lib/user-settings/queries";
import {
  seedPendingPayment,
  seedPublishedAnnouncement,
  seedRegistration,
  seedUser,
} from "./helpers/seed";
import { useIntegrationDb } from "./helpers/setup";

const run = process.env.OVAL_INTEGRATION === "1" ? describe : describe.skip;

async function enableRentalTariff(capacity = 1) {
  const admin = await seedUser(
    `tariff-admin-${crypto.randomUUID().slice(0, 8)}`,
  );
  await updateServiceTariff({
    kind: "rental",
    enabled: true,
    rentalCapacity: capacity,
    actorUserId: admin,
  });
}

run("training checkout with equipment", () => {
  useIntegrationDb();

  beforeEach(async () => {
    process.env.PAYMENT_PROVIDER = "mock";
    await enableRentalTariff(1);
  });

  afterEach(() => {
    process.env.PAYMENT_PROVIDER = "mock";
  });

  it("bundles equipment into one training payment and activates the order", async () => {
    const userId = await seedUser("equipment-pay");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 50_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    const applied = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const equipmentCents = readBikeRentalPriceCents();
    expect(applied.amountCents).toBe(50_000 + equipmentCents);

    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    expect(pay?.kind).toBe("training");
    expect(pay?.metadata?.withEquipment).toBe(true);

    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.userId, userId),
          eq(serviceOrders.trainingSessionId, sessionId),
        ),
      );
    expect(order?.status).toBe("pending");

    const confirmed = await confirmPaymentSucceeded({
      paymentId: pay!.id,
      provider: pay!.provider,
      webhookDeliveryId: `int-${Date.now()}`,
      source: "admin_mock",
    });
    expect(confirmed.ok).toBe(true);
    const [active] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, order!.id));
    expect(active?.status).toBe("active");
    const rentalPayments = await db
      .select()
      .from(payments)
      .where(eq(payments.serviceOrderId, order!.id));
    expect(rentalPayments).toHaveLength(0);
  });

  it("rejects bundled service checkout", async () => {
    const userId = await seedUser("equipment-bundle-block");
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
    expect(applied.ok).toBe(true);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order).toBeTruthy();
    expect(await isEquipmentOrderBundledWithTrainingPayment(order!.id)).toBe(
      true,
    );
    const blocked = await ensurePaymentForServiceOrder(order!.id, userId);
    expect(blocked).toMatchObject({
      ok: false,
      error: "Инвентарь оплачивается вместе с тренировкой",
    });
  });

  it("sends equipment wording in T-Bank Init", async () => {
    process.env.TBANK_TERMINAL_KEY = "TestTerminal";
    process.env.TBANK_PASSWORD = "test-password";
    process.env.PAYMENT_PROVIDER = "tbank";
    process.env.BETTER_AUTH_URL = "https://velodrom55.ru";
    const userId = await seedUser("equipment-init");
    const title = "Ночная";
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 50_000,
      title,
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 50_000, "tbank");
    const applied = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    if (!applied.ok) throw new Error(applied.error);

    const initBodies: Record<string, unknown>[] = [];
    setTbankFetchForTests(async (_url, init) => {
      initBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      return Response.json({
        Success: true,
        ErrorCode: "0",
        PaymentId: "991001",
        PaymentURL: "https://pay.test/init",
        Status: "NEW",
      });
    });

    const started = await startTbankCheckout({
      paymentId,
      purpose: applied.purpose,
      amountCents: applied.amountCents,
      receiptContact: { email: "pay@test.example" },
      checkoutSignature: applied.checkoutSignature,
    });
    setTbankFetchForTests(null);
    expect(started.ok).toBe(true);
    const initBody = initBodies[0];
    if (!initBody) throw new Error("Init body not captured");
    expect(initBody.Amount).toBe(50_000 + readBikeRentalPriceCents());
    expect(initBody.Description).toMatch(
      /Оплата тренировки с инвентарём: \d{2}\.\d{2} Ночная/,
    );
    const receipt = initBody.Receipt as { Items?: { Name?: string }[] };
    expect(receipt?.Items?.[0]?.Name).toMatch(
      /Тренировка с инвентарём \d{2}\.\d{2} Ночная/,
    );
  });

  it("blocks equipment when the offer is disabled", async () => {
    const userId = await seedUser("equipment-off");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 30_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await setBikeRentalOfferEnabled(userId, false);
    const applied = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    expect(applied).toMatchObject({ ok: false });
  });

  it("reuses Init only for the same checkout signature", async () => {
    process.env.TBANK_TERMINAL_KEY = "TestTerminal";
    process.env.TBANK_PASSWORD = "test-password";
    process.env.PAYMENT_PROVIDER = "tbank";
    process.env.BETTER_AUTH_URL = "https://velodrom55.ru";
    const userId = await seedUser("equipment-reuse");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 50_000,
      title: "Reuse",
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 50_000, "tbank");
    const applied = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: false,
    });
    if (!applied.ok) throw new Error(applied.error);

    let initCalls = 0;
    setTbankFetchForTests(async (url, init) => {
      if (String(url).endsWith("/Cancel")) {
        return Response.json({
          Success: true,
          ErrorCode: "0",
          Status: "CANCELED",
        });
      }
      initCalls += 1;
      const body = JSON.parse(String(init?.body)) as { OrderId?: string };
      return Response.json({
        Success: true,
        ErrorCode: "0",
        PaymentId: `99200${initCalls}`,
        PaymentURL: `https://pay.test/${body.OrderId}`,
        Status: "NEW",
      });
    });

    const params = {
      paymentId,
      purpose: applied.purpose,
      amountCents: applied.amountCents,
      receiptContact: { email: "pay@test.example" },
      checkoutSignature: applied.checkoutSignature,
    };
    const first = await startTbankCheckout(params);
    const second = await startTbankCheckout(params);
    expect(first.ok && second.ok).toBe(true);
    expect(initCalls).toBe(1);

    const withEquipment = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    if (!withEquipment.ok) throw new Error(withEquipment.error);
    const third = await startTbankCheckout({
      paymentId,
      purpose: withEquipment.purpose,
      amountCents: withEquipment.amountCents,
      receiptContact: { email: "pay@test.example" },
      checkoutSignature: withEquipment.checkoutSignature,
    });
    expect(third.ok).toBe(true);
    expect(initCalls).toBe(2);
    setTbankFetchForTests(null);
    void trainingCheckoutSignature;
    void paymentPurpose;
    void sessionId;
  });

  it("keeps the training price when equipment cannot be added", async () => {
    const userId = await seedUser("equipment-blocked");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 30_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    const admin = await seedUser("tariff-off-admin");
    await updateServiceTariff({
      kind: "rental",
      enabled: false,
      actorUserId: admin,
    });
    const disabled = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    expect(disabled.ok).toBe(false);
    const [afterTariff] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    expect(afterTariff?.amountCents).toBe(30_000);

    await enableRentalTariff(1);
    const holder = await seedUser("equipment-holder");
    const holderReg = await seedRegistration(holder, sessionId);
    await ensurePaymentForRegistration(holderReg, holder);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: holderReg,
          userId: holder,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    const noSeat = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    expect(noSeat.ok).toBe(false);
    const orders = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(orders).toHaveLength(0);
  });

  it("ordinary payment does not create an equipment order", async () => {
    const userId = await seedUser("equipment-plain");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    const applied = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: false,
    });
    expect(applied.ok).toBe(true);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    await confirmPaymentSucceeded({
      paymentId: pay!.id,
      provider: pay!.provider,
      webhookDeliveryId: `plain-${Date.now()}`,
      source: "admin_mock",
    });
    const orders = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(orders).toHaveLength(0);
  });

  it("switching back to ordinary cancels the pending equipment order", async () => {
    const userId = await seedUser("equipment-switch");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: regId,
          userId,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    const switched = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: false,
    });
    expect(switched.ok).toBe(true);
    if (!switched.ok) return;
    expect(switched.amountCents).toBe(40_000);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order?.status).toBe("cancelled");
  });

  it("holds the last seat after 15 minutes while the training payment is pending", async () => {
    const first = await seedUser("equipment-hold-a");
    const second = await seedUser("equipment-hold-b");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const firstReg = await seedRegistration(first, sessionId);
    const secondReg = await seedRegistration(second, sessionId);
    await ensurePaymentForRegistration(firstReg, first);
    await ensurePaymentForRegistration(secondReg, second);
    const started = new Date("2026-12-01T10:00:00Z");
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: firstReg,
          userId: first,
          withEquipment: true,
          now: started,
        })
      ).ok,
    ).toBe(true);
    const later = new Date(started.getTime() + 16 * 60 * 1000);
    const blocked = await applyTrainingCheckoutChoice({
      registrationId: secondReg,
      userId: second,
      withEquipment: true,
      now: later,
    });
    expect(blocked.ok).toBe(false);
  });

  it("does not add equipment twice when a legacy rental is already paid", async () => {
    const userId = await seedUser("equipment-legacy");
    const coach = await seedUser("equipment-legacy-coach");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    const created = await createRentalOrder({ userId, sessionId });
    if (!created.ok) throw new Error(created.error);
    const paid = await markServiceOrderPaid({
      orderId: created.orderId,
      method: "cash",
      actorUserId: coach,
    });
    expect(paid.ok).toBe(true);
    const applied = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    expect(applied.ok).toBe(false);
    const ordinary = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: false,
    });
    expect(ordinary.ok).toBe(true);
    if (!ordinary.ok) return;
    expect(ordinary.amountCents).toBe(40_000);
  });

  it("still lets an old rental order open its own payment", async () => {
    const userId = await seedUser("equipment-old-pay");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    await seedRegistration(userId, sessionId);
    const created = await createRentalOrder({ userId, sessionId });
    if (!created.ok) throw new Error(created.error);
    const ensured = await ensurePaymentForServiceOrder(created.orderId, userId);
    expect(ensured.ok).toBe(true);
  });

  it("cash confirmation without Pay keeps the training price", async () => {
    const userId = await seedUser("equipment-cash");
    const coach = await seedUser("equipment-cash-coach");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    const paid = await markRegistrationPaid({
      registrationId: regId,
      source: "admin_onsite",
      actorUserId: coach,
      method: "cash",
    });
    expect(paid.ok).toBe(true);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    expect(pay?.amountCents).toBe(40_000);
    const orders = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(orders).toHaveLength(0);
  });

  it("blocks a second payment, cancel and rental refund for a bundled order", async () => {
    const userId = await seedUser("equipment-admin-block");
    const coach = await seedUser("equipment-admin-coach");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 40_000,
    });
    const regId = await seedRegistration(userId, sessionId);
    await ensurePaymentForRegistration(regId, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: regId,
          userId,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(
      await markServiceOrderPaid({
        orderId: order!.id,
        method: "cash",
        actorUserId: coach,
      }),
    ).toMatchObject({ ok: false });
    expect(
      await cancelServiceOrder({
        orderId: order!.id,
        actorUserId: coach,
        viewer: "staff",
        source: "admin",
      }),
    ).toMatchObject({ ok: false });
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    await confirmPaymentSucceeded({
      paymentId: pay!.id,
      provider: pay!.provider,
      webhookDeliveryId: `block-${Date.now()}`,
      source: "admin_mock",
    });
    expect(
      await refundServiceOrder({
        orderId: order!.id,
        actorUserId: coach,
        mode: "full",
      }),
    ).toMatchObject({ ok: false });
  });

  it("refunds the bundled equipment order with the training", async () => {
    const userId = await seedUser("equipment-refund");
    const coach = await seedUser("equipment-refund-coach");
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
    await confirmPaymentSucceeded({
      paymentId: pay!.id,
      provider: pay!.provider,
      webhookDeliveryId: `ref-${Date.now()}`,
      source: "admin_mock",
    });
    const receipt = await buildTrainingRefundReceipt(pay!.id, pay!.amountCents);
    const items = receipt?.Items as { Name?: string }[] | undefined;
    expect(items?.[0]?.Name).toMatch(
      /^Возврат: Тренировка с инвентарём \d{2}\.\d{2}/,
    );
    await refundRegistration({
      registrationId: regId,
      actorUserId: coach,
    });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order?.status).toBe("refunded");
  });

  it("transfers a bundled equipment order when the target has a seat", async () => {
    const userId = await seedUser("equipment-transfer");
    const coach = await seedUser("equipment-transfer-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To",
    });
    const regId = await seedRegistration(userId, from.sessionId);
    await ensurePaymentForRegistration(regId, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: regId,
          userId,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    await confirmPaymentSucceeded({
      paymentId: pay!.id,
      provider: pay!.provider,
      webhookDeliveryId: `tr-${Date.now()}`,
      source: "admin_mock",
    });
    await transferRegistration({
      registrationId: regId,
      targetSessionId: to.sessionId,
      actorUserId: coach,
    });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order?.trainingSessionId).toBe(to.sessionId);
    expect(order?.status).toBe("active");
  });

  it("refuses a transfer when the target has no equipment seat", async () => {
    const userId = await seedUser("equipment-transfer-full");
    const holder = await seedUser("equipment-transfer-holder");
    const coach = await seedUser("equipment-transfer-full-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From full",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To full",
    });
    const regId = await seedRegistration(userId, from.sessionId);
    await ensurePaymentForRegistration(regId, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: regId,
          userId,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    await confirmPaymentSucceeded({
      paymentId: pay!.id,
      provider: pay!.provider,
      webhookDeliveryId: `trf-${Date.now()}`,
      source: "admin_mock",
    });
    const holderReg = await seedRegistration(holder, to.sessionId);
    await ensurePaymentForRegistration(holderReg, holder);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: holderReg,
          userId: holder,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    const [holderPay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, holderReg));
    await confirmPaymentSucceeded({
      paymentId: holderPay!.id,
      provider: holderPay!.provider,
      webhookDeliveryId: `trh-${Date.now()}`,
      source: "admin_mock",
    });
    await expect(
      transferRegistration({
        registrationId: regId,
        targetSessionId: to.sessionId,
        actorUserId: coach,
      }),
    ).rejects.toThrow(/Велосипедов клуба не осталось/);
  });

  it("sends ordinary training Amount and receipt name in Init", async () => {
    process.env.TBANK_TERMINAL_KEY = "TestTerminal";
    process.env.TBANK_PASSWORD = "test-password";
    process.env.PAYMENT_PROVIDER = "tbank";
    process.env.BETTER_AUTH_URL = "https://velodrom55.ru";
    const userId = await seedUser("equipment-init-plain");
    const { sessionId } = await seedPublishedAnnouncement({
      priceCents: 50_000,
      title: "Ночная",
    });
    const regId = await seedRegistration(userId, sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 50_000, "tbank");
    const applied = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: false,
    });
    if (!applied.ok) throw new Error(applied.error);
    const initBodies: Record<string, unknown>[] = [];
    setTbankFetchForTests(async (_url, init) => {
      initBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      return Response.json({
        Success: true,
        ErrorCode: "0",
        PaymentId: "991101",
        PaymentURL: "https://pay.test/plain",
        Status: "NEW",
      });
    });
    const started = await startTbankCheckout({
      paymentId,
      purpose: applied.purpose,
      amountCents: applied.amountCents,
      receiptContact: { email: "pay@test.example" },
      checkoutSignature: applied.checkoutSignature,
    });
    setTbankFetchForTests(null);
    expect(started.ok).toBe(true);
    const initBody = initBodies[0];
    if (!initBody) throw new Error("Init body not captured");
    expect(initBody.Amount).toBe(50_000);
    expect(initBody.Description).toMatch(
      /Оплата тренировки: \d{2}\.\d{2} Ночная/,
    );
    const receipt = initBody.Receipt as { Items?: { Name?: string }[] };
    expect(receipt?.Items?.[0]?.Name).toMatch(/^\d{2}\.\d{2} Ночная/);
  });

  it("rejects Init when the checkout amount already changed", async () => {
    process.env.TBANK_TERMINAL_KEY = "TestTerminal";
    process.env.TBANK_PASSWORD = "test-password";
    process.env.PAYMENT_PROVIDER = "tbank";
    process.env.BETTER_AUTH_URL = "https://velodrom55.ru";
    const userId = await seedUser("equipment-stale-amount");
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
    const bundled = await applyTrainingCheckoutChoice({
      registrationId: regId,
      userId,
      withEquipment: true,
    });
    if (!bundled.ok) throw new Error(bundled.error);

    setTbankFetchForTests(async () =>
      Response.json({
        Success: true,
        ErrorCode: "0",
        PaymentId: "993001",
        PaymentURL: "https://pay.test/stale",
        Status: "NEW",
      }),
    );
    const started = await startTbankCheckout({
      paymentId,
      purpose: ordinary.purpose,
      amountCents: ordinary.amountCents,
      receiptContact: { email: "pay@test.example" },
      checkoutSignature: ordinary.checkoutSignature,
    });
    setTbankFetchForTests(null);
    expect(started).toMatchObject({ ok: false });
    void sessionId;
  });

  it("refunds bundled equipment after a transfer", async () => {
    const userId = await seedUser("equipment-transfer-refund");
    const coach = await seedUser("equipment-transfer-refund-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From refund",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To refund",
    });
    const regId = await seedRegistration(userId, from.sessionId);
    await ensurePaymentForRegistration(regId, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: regId,
          userId,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, regId));
    await confirmPaymentSucceeded({
      paymentId: pay!.id,
      provider: pay!.provider,
      webhookDeliveryId: `trr-${Date.now()}`,
      source: "admin_mock",
    });
    await transferRegistration({
      registrationId: regId,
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
    await refundRegistration({
      registrationId: dest!.id,
      actorUserId: coach,
    });
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order?.status).toBe("refunded");
    const [paid] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, pay!.id));
    expect(paid?.status).toBe("cancelled");
  });

  it("transfers equipment when the target already has a pending bundle", async () => {
    await enableRentalTariff(2);
    const userId = await seedUser("equipment-transfer-pending");
    const coach = await seedUser("equipment-transfer-pending-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From pending",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To pending",
    });
    const fromReg = await seedRegistration(userId, from.sessionId);
    await ensurePaymentForRegistration(fromReg, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: fromReg,
          userId,
          withEquipment: true,
        })
      ).ok,
    ).toBe(true);
    const [fromPay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, fromReg));
    await confirmPaymentSucceeded({
      paymentId: fromPay!.id,
      provider: fromPay!.provider,
      webhookDeliveryId: `trp-${Date.now()}`,
      source: "admin_mock",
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
    const orders = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    const active = orders.filter((row) => row.status === "active");
    expect(active).toHaveLength(1);
    expect(active[0]?.trainingSessionId).toBe(to.sessionId);
    expect(orders.some((row) => row.status === "cancelled")).toBe(true);
  });

  it("cancels destination pending equipment when transferring training without rental", async () => {
    const userId = await seedUser("equipment-transfer-plain");
    const coach = await seedUser("equipment-transfer-plain-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From plain",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To plain",
    });
    const fromReg = await seedRegistration(userId, from.sessionId);
    await ensurePaymentForRegistration(fromReg, userId);
    expect(
      (
        await applyTrainingCheckoutChoice({
          registrationId: fromReg,
          userId,
          withEquipment: false,
        })
      ).ok,
    ).toBe(true);
    const [fromPay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, fromReg));
    await confirmPaymentSucceeded({
      paymentId: fromPay!.id,
      provider: fromPay!.provider,
      webhookDeliveryId: `trplain-${Date.now()}`,
      source: "admin_mock",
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
    const [destPay] = await db
      .select()
      .from(payments)
      .where(eq(payments.registrationId, toReg));
    expect(destPay?.status).toBe("cancelled");
    const [order] = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.userId, userId));
    expect(order?.status).toBe("cancelled");
    expect(order?.trainingSessionId).toBe(to.sessionId);
  });

  it("does not refund the bank for a moved registration", async () => {
    process.env.TBANK_TERMINAL_KEY = "TestTerminal";
    process.env.TBANK_PASSWORD = "test-password";
    process.env.PAYMENT_PROVIDER = "tbank";
    process.env.BETTER_AUTH_URL = "https://velodrom55.ru";
    const userId = await seedUser("equipment-stale-refund");
    const coach = await seedUser("equipment-stale-refund-coach");
    const from = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "From stale refund",
    });
    const mid = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "Mid stale refund",
    });
    const to = await seedPublishedAnnouncement({
      priceCents: 40_000,
      title: "To stale refund",
    });
    const regId = await seedRegistration(userId, from.sessionId);
    const paymentId = await seedPendingPayment(userId, regId, 40_000, "tbank");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        externalId: "777888999",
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
    await transferRegistration({
      registrationId: midReg!.id,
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
        registrationId: midReg!.id,
        actorUserId: coach,
      }),
    ).rejects.toThrow(/оплаченной записи/);
    setTbankFetchForTests(null);
    expect(cancelCalls).toBe(0);
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(pay?.status).toBe("succeeded");
    const [dest] = await db
      .select()
      .from(registrations)
      .where(
        and(
          eq(registrations.userId, userId),
          eq(registrations.trainingSessionId, to.sessionId),
        ),
      );
    expect(dest?.paymentState).toBe("paid");
    expect(dest?.status).toBe("active");
  });
});
