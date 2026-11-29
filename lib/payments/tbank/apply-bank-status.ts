import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
import { confirmPaymentSucceeded } from "@/lib/payments/confirm-payment";
import { markPaymentFailed } from "@/lib/payments/mark-failed";
import { refundRegistrationInTx } from "@/lib/payments/refund-registration-db";
import {
  isTbankProviderPaymentId,
  TBANK_TERMINAL_FAILURE,
} from "@/lib/payments/tbank/payment-id";
import { publishSessionRegistrationsChanged } from "@/lib/realtime/publish-session-registrations-changed";

const PROVIDER = "tbank";

export async function applyTbankStatusToPayment(
  paymentId: string,
  status: string,
  opts?: {
    webhookDeliveryId?: string;
    webhookPayload?: Record<string, unknown>;
    providerPaymentId?: string;
    bankReportedSuccess?: boolean;
  },
): Promise<void> {
  if (status === "CONFIRMED" && opts?.bankReportedSuccess === false) {
    console.warn("[tbank] CONFIRMED with Success=false", paymentId);
    return;
  }
  if (status === "CONFIRMED") {
    await confirmPaymentSucceeded({
      paymentId,
      provider: PROVIDER,
      externalId: opts?.providerPaymentId,
      webhookDeliveryId: opts?.webhookDeliveryId,
      webhookPayload: opts?.webhookPayload,
      source: "webhook",
    });
    return;
  }
  if (TBANK_TERMINAL_FAILURE.has(status)) {
    await markPaymentFailed({
      paymentId,
      provider: PROVIDER,
      bankStatus: status,
      clearProviderPayment: true,
    });
    return;
  }
  if (status === "REVERSED") {
    const pay = await loadPayment(paymentId);
    if (!pay) return;
    if (pay.status === "succeeded" && pay.registrationId) {
      await refundRegistrationAfterProvider(pay.registrationId);
    } else if (pay.status === "pending" || pay.status === "failed") {
      await markPaymentFailed({
        paymentId,
        provider: PROVIDER,
        bankStatus: status,
        clearProviderPayment: true,
      });
    }
    return;
  }
  if (status === "REFUNDED") {
    const pay = await loadPayment(paymentId);
    if (!pay) return;
    if (pay.status === "succeeded" && pay.registrationId) {
      await refundRegistrationAfterProvider(pay.registrationId);
    }
    return;
  }
  if (status === "PARTIAL_REFUNDED") {
    const pay = await loadPayment(paymentId);
    if (!pay) return;
    await db
      .update(payments)
      .set({
        metadata: { ...(pay.metadata ?? {}), tbankStatus: status },
        updatedAt: new Date(),
      })
      .where(eq(payments.id, pay.id));
    return;
  }
  const pay = await loadPayment(paymentId);
  if (!pay) return;
  await db
    .update(payments)
    .set({
      metadata: { ...(pay.metadata ?? {}), tbankStatus: status },
      updatedAt: new Date(),
    })
    .where(eq(payments.id, pay.id));
}

async function refundRegistrationAfterProvider(
  registrationId: string,
): Promise<void> {
  const sessionId = await db.transaction((tx) =>
    refundRegistrationInTx(tx, registrationId, null),
  );
  await publishSessionRegistrationsChanged(sessionId);
}

async function loadPayment(paymentId: string) {
  const rows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  return rows[0];
}

export async function syncTbankPaymentFromProvider(
  paymentId: string,
): Promise<void> {
  const pay = await loadPayment(paymentId);
  if (
    !pay ||
    pay.provider !== PROVIDER ||
    !isTbankProviderPaymentId(pay.externalId)
  ) {
    return;
  }
  const externalId = pay.externalId;
  if (!externalId) return;
  const { tbankGetState } = await import("@/lib/payments/tbank/client");
  const state = await tbankGetState(externalId);
  if (!state.ok || !state.status) return;
  await applyTbankStatusToPayment(paymentId, state.status, {
    providerPaymentId: externalId,
  });
}
