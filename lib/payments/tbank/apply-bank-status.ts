import { eq } from "drizzle-orm";
import { applyServiceOrderEffects } from "@/lib/app/effects";
import { applyBankServiceRefund } from "@/lib/bike-services/service";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
import { getCurrentPaidRegistrationIdForPayment } from "@/lib/payments/checkout";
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
    bankAmount?: number;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (status === "CONFIRMED" && opts?.bankReportedSuccess === false) {
    console.warn("[tbank] CONFIRMED with Success=false", paymentId);
    return { ok: true };
  }
  if (status === "CONFIRMED") {
    const confirmed = await confirmPaymentSucceeded({
      paymentId,
      provider: PROVIDER,
      externalId: opts?.providerPaymentId,
      webhookDeliveryId: opts?.webhookDeliveryId,
      webhookPayload: opts?.webhookPayload,
      source: "webhook",
    });
    if (!confirmed.ok) {
      return { ok: false, error: confirmed.error };
    }
    return { ok: true };
  }
  if (TBANK_TERMINAL_FAILURE.has(status)) {
    await markPaymentFailed({
      paymentId,
      provider: PROVIDER,
      bankStatus: status,
      clearProviderPayment: true,
    });
    return { ok: true };
  }
  if (status === "REVERSED" || status === "REFUNDED") {
    const pay = await loadPayment(paymentId);
    if (!pay) return { ok: true };
    if (pay.status === "succeeded") {
      if (pay.kind === "training" && pay.registrationId) {
        await refundRegistrationAfterProvider(
          await getCurrentPaidRegistrationIdForPayment(pay.registrationId),
        );
      } else if (pay.serviceOrderId && pay.refundedAmountCents === 0) {
        const applied = await applyBankServiceRefund(pay.serviceOrderId);
        if (applied) {
          await applyServiceOrderEffects({
            sessionIds: applied.sessionId ? [applied.sessionId] : [],
          });
        }
      }
    } else if (
      status === "REVERSED" &&
      (pay.status === "pending" || pay.status === "failed")
    ) {
      await markPaymentFailed({
        paymentId,
        provider: PROVIDER,
        bankStatus: status,
        clearProviderPayment: true,
      });
    }
    return { ok: true };
  }
  if (status === "PARTIAL_REFUNDED") {
    const pay = await loadPayment(paymentId);
    if (!pay) return { ok: true };
    const bankAmount = opts?.bankAmount;
    if (
      pay.kind !== "training" &&
      bankAmount !== undefined &&
      bankAmount !== pay.refundedAmountCents &&
      bankAmount !== pay.amountCents
    ) {
      console.warn(
        "[tbank] partial refund amount mismatch",
        pay.id,
        bankAmount,
        pay.refundedAmountCents,
      );
    }
    await db
      .update(payments)
      .set({
        metadata: {
          ...(pay.metadata ?? {}),
          tbankStatus: status,
          ...(bankAmount !== undefined
            ? { tbankNotifiedAmount: bankAmount }
            : {}),
        },
        updatedAt: new Date(),
      })
      .where(eq(payments.id, pay.id));
    return { ok: true };
  }
  const pay = await loadPayment(paymentId);
  if (!pay) return { ok: true };
  await db
    .update(payments)
    .set({
      metadata: { ...(pay.metadata ?? {}), tbankStatus: status },
      updatedAt: new Date(),
    })
    .where(eq(payments.id, pay.id));
  return { ok: true };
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
