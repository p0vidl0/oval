import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments, registrations } from "@/lib/db/schema";
import { isTbankPaymentProvider } from "@/lib/payments/config";
import type { PaymentPurpose } from "@/lib/payments/purpose";
import { tbankInit } from "@/lib/payments/tbank/client";
import { isTbankConfigured } from "@/lib/payments/tbank/config";
import {
  clearTbankInitInFlight,
  isTbankInitInFlight,
  TBANK_INIT_BUSY_MESSAGE,
} from "@/lib/payments/tbank/init-lock";
import { nextTbankAttempt } from "@/lib/payments/tbank/order-id";
import {
  isReusableTbankCheckout,
  isTbankProviderPaymentId,
} from "@/lib/payments/tbank/payment-id";
import type { ReceiptContact } from "@/lib/payments/tbank/receipt";
import {
  closeStaleTbankCheckouts,
  rememberStaleTbankPaymentId,
} from "@/lib/payments/tbank/stale-checkout";

export type StartTbankCheckoutResult =
  | { ok: true; paymentUrl: string }
  | { ok: false; error: string };

type PrepareResult =
  | { kind: "reuse"; paymentUrl: string }
  | {
      kind: "init";
      paymentId: string;
      attempt: number;
      amountCents: number;
      reservedMeta: Record<string, unknown>;
    }
  | { kind: "busy" }
  | { kind: "unavailable"; error: string };

const CHECKOUT_CHANGED_MESSAGE =
  "Сумма оплаты изменилась. Обновите страницу и оплатите снова.";

function isOpenCheckoutPayment(status: string) {
  return status === "pending" || status === "failed";
}

async function trainingRegistrationStillDue(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  payment: typeof payments.$inferSelect,
) {
  if (payment.kind !== "training" || !payment.registrationId) return true;
  const rows = await tx
    .select({
      status: registrations.status,
      paymentState: registrations.paymentState,
    })
    .from(registrations)
    .where(eq(registrations.id, payment.registrationId))
    .limit(1);
  const registration = rows[0];
  return (
    registration?.status === "active" && registration.paymentState === "due"
  );
}

async function prepareTbankCheckout(params: {
  paymentId: string;
  amountCents: number;
  checkoutSignature?: string;
}): Promise<PrepareResult> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, params.paymentId))
      .for("update");
    const payment = rows[0];
    if (!payment || !isOpenCheckoutPayment(payment.status)) {
      return { kind: "unavailable", error: "Платёж недоступен" };
    }
    if (!(await trainingRegistrationStillDue(tx, payment))) {
      return { kind: "unavailable", error: "Платёж недоступен" };
    }
    if (payment.amountCents !== params.amountCents) {
      return { kind: "unavailable", error: CHECKOUT_CHANGED_MESSAGE };
    }
    const meta = { ...(payment.metadata ?? {}) };
    const savedUrl =
      typeof meta.tbankPaymentUrl === "string"
        ? meta.tbankPaymentUrl
        : undefined;
    const savedSignature =
      typeof meta.tbankCheckoutSignature === "string"
        ? meta.tbankCheckoutSignature
        : undefined;
    if (
      params.checkoutSignature &&
      savedSignature &&
      params.checkoutSignature !== savedSignature
    ) {
      return { kind: "unavailable", error: CHECKOUT_CHANGED_MESSAGE };
    }
    const signatureMatches =
      !params.checkoutSignature ||
      !savedSignature ||
      params.checkoutSignature === savedSignature;
    if (
      payment.status === "pending" &&
      isTbankProviderPaymentId(payment.externalId) &&
      isReusableTbankCheckout(meta, savedUrl) &&
      savedUrl &&
      signatureMatches
    ) {
      return { kind: "reuse", paymentUrl: savedUrl };
    }
    if (isTbankInitInFlight(meta)) {
      return { kind: "busy" };
    }

    const attempt = nextTbankAttempt(meta);
    const reservedMeta: Record<string, unknown> = {
      ...meta,
      tbankAttempt: attempt,
      tbankInitInFlightAt: new Date().toISOString(),
    };
    delete reservedMeta.tbankPaymentUrl;
    delete reservedMeta.tbankLastInitError;
    await tx
      .update(payments)
      .set({
        provider: "tbank",
        metadata: reservedMeta,
        updatedAt: new Date(),
      })
      .where(eq(payments.id, payment.id));

    return {
      kind: "init",
      paymentId: payment.id,
      attempt,
      amountCents: payment.amountCents,
      reservedMeta,
    };
  });
}

export async function startTbankCheckout(params: {
  paymentId: string;
  purpose: PaymentPurpose;
  amountCents: number;
  receiptContact: ReceiptContact;
  checkoutSignature?: string;
}): Promise<StartTbankCheckoutResult> {
  if (!isTbankPaymentProvider() || !isTbankConfigured()) {
    return { ok: false, error: "Онлайн-оплата не настроена" };
  }

  await closeStaleTbankCheckouts(params.paymentId);

  const prepared = await prepareTbankCheckout({
    paymentId: params.paymentId,
    amountCents: params.amountCents,
    checkoutSignature: params.checkoutSignature,
  });
  if (prepared.kind === "unavailable") {
    return { ok: false, error: prepared.error };
  }
  if (prepared.kind === "reuse") {
    return { ok: true, paymentUrl: prepared.paymentUrl };
  }
  if (prepared.kind === "busy") {
    return { ok: false, error: TBANK_INIT_BUSY_MESSAGE };
  }

  const { paymentId, attempt, reservedMeta } = prepared;
  const init = await tbankInit({
    paymentId,
    attempt,
    amountCents: prepared.amountCents,
    description: params.purpose.description,
    returnPath: params.purpose.returnPath,
    receiptContact: params.receiptContact,
    itemName: params.purpose.receiptItemName,
  });

  if (!init.ok) {
    await db
      .update(payments)
      .set({
        metadata: clearTbankInitInFlight({
          ...reservedMeta,
          tbankLastInitError: init.error,
        }),
        updatedAt: new Date(),
      })
      .where(eq(payments.id, paymentId));
    return { ok: false, error: init.error };
  }

  const attached = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId))
      .for("update");
    const payment = rows[0];
    const currentAttempt =
      typeof payment?.metadata?.tbankAttempt === "number"
        ? payment.metadata.tbankAttempt
        : Number(payment?.metadata?.tbankAttempt);
    if (
      !payment ||
      !isOpenCheckoutPayment(payment.status) ||
      currentAttempt !== attempt ||
      !(await trainingRegistrationStillDue(tx, payment))
    ) {
      return { ok: false as const, stalePaymentId: init.paymentId };
    }
    const currentSignature =
      typeof payment.metadata?.tbankCheckoutSignature === "string"
        ? payment.metadata.tbankCheckoutSignature
        : undefined;
    const signatureChanged =
      Boolean(params.checkoutSignature) &&
      Boolean(currentSignature) &&
      params.checkoutSignature !== currentSignature;
    if (payment.amountCents !== prepared.amountCents || signatureChanged) {
      return { ok: false as const, stalePaymentId: init.paymentId };
    }
    await tx
      .update(payments)
      .set({
        status: "pending",
        provider: "tbank",
        externalId: init.paymentId,
        metadata: clearTbankInitInFlight({
          ...reservedMeta,
          ...(payment.metadata ?? {}),
          tbankPaymentUrl: init.paymentUrl,
          tbankAttempt: attempt,
          tbankOrderId: init.orderId,
          tbankStatus: init.status,
          receiptEmail: params.receiptContact.email,
          receiptPhone: params.receiptContact.phone,
          ...(params.checkoutSignature
            ? { tbankCheckoutSignature: params.checkoutSignature }
            : {}),
        }),
        updatedAt: new Date(),
      })
      .where(eq(payments.id, paymentId));
    return { ok: true as const };
  });

  if (!attached.ok) {
    await closeOrRememberOrphanInit(paymentId, attached.stalePaymentId);
    return { ok: false, error: CHECKOUT_CHANGED_MESSAGE };
  }

  return { ok: true, paymentUrl: init.paymentUrl };
}

async function closeOrRememberOrphanInit(
  paymentId: string,
  providerPaymentId: string,
) {
  const { tbankCancel } = await import("@/lib/payments/tbank/client");
  await tbankCancel(providerPaymentId);
  const rows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  const payment = rows[0];
  if (!payment) return;
  await db
    .update(payments)
    .set({
      metadata: rememberStaleTbankPaymentId(
        clearTbankInitInFlight({ ...(payment.metadata ?? {}) }),
        providerPaymentId,
      ),
      updatedAt: new Date(),
    })
    .where(eq(payments.id, paymentId));
}
