import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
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

export type StartTbankCheckoutResult =
  | { ok: true; paymentUrl: string }
  | { ok: false; error: string };

type PrepareResult =
  | { kind: "reuse"; paymentUrl: string }
  | {
      kind: "init";
      paymentId: string;
      attempt: number;
      baseMeta: Record<string, unknown>;
      reservedMeta: Record<string, unknown>;
    }
  | { kind: "busy" }
  | { kind: "unavailable"; error: string };

async function prepareTbankCheckout(
  paymentId: string,
  checkoutSignature?: string,
): Promise<PrepareResult> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId))
      .for("update");
    const payment = rows[0];
    if (!payment || payment.status === "succeeded") {
      return { kind: "unavailable", error: "Платёж недоступен" };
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
    const signatureMatches =
      !checkoutSignature ||
      !savedSignature ||
      checkoutSignature === savedSignature;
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
      baseMeta: meta,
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

  const prepared = await prepareTbankCheckout(
    params.paymentId,
    params.checkoutSignature,
  );
  if (prepared.kind === "unavailable") {
    return { ok: false, error: prepared.error };
  }
  if (prepared.kind === "reuse") {
    return { ok: true, paymentUrl: prepared.paymentUrl };
  }
  if (prepared.kind === "busy") {
    return { ok: false, error: TBANK_INIT_BUSY_MESSAGE };
  }

  const { paymentId, attempt, baseMeta, reservedMeta } = prepared;
  const init = await tbankInit({
    paymentId,
    attempt,
    amountCents: params.amountCents,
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

  await db
    .update(payments)
    .set({
      status: "pending",
      provider: "tbank",
      externalId: init.paymentId,
      metadata: clearTbankInitInFlight({
        ...baseMeta,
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

  return { ok: true, paymentUrl: init.paymentUrl };
}
