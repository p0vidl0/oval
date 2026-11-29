import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
import { tbankCancel } from "@/lib/payments/tbank/client";
import { isTbankProviderPaymentId } from "@/lib/payments/tbank/payment-id";

export type RefundCaptureOptions = {
  amountCents?: number;
  receipt?: Record<string, unknown>;
  /** Cancel при pending/failed, если списание уже прошло в банке. */
  allowPending?: boolean;
};

/**
 * Отмена списания в Т-Банке по id платежа. Наличные и перевод банк не трогают.
 * Частичная сумма и чек — для возврата; полный возврат услуг тоже с Amount и Receipt.
 * Ошибка банка не меняет БД — её меняет вызывающий код только после `{ ok: true }`.
 */
export async function refundProviderPaymentIfNeeded(
  paymentId: string,
  options?: RefundCaptureOptions,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return cancelTbankPaymentCapture(paymentId, options);
}

export async function cancelTbankPaymentCapture(
  paymentId: string,
  options?: RefundCaptureOptions,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const payRows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  const pay = payRows[0];
  if (
    !pay ||
    pay.provider !== "tbank" ||
    pay.method !== "online" ||
    !isTbankProviderPaymentId(pay.externalId)
  ) {
    return { ok: true };
  }
  const cancellable =
    pay.status === "succeeded" ||
    (options?.allowPending === true &&
      (pay.status === "pending" || pay.status === "failed"));
  if (!cancellable) {
    return { ok: true };
  }
  const externalId = pay.externalId;
  if (!externalId) return { ok: true };

  const amountCents = options?.amountCents ?? pay.amountCents;
  const needsExplicitAmount =
    options?.receipt != null || amountCents < pay.amountCents;
  try {
    const cancel = await tbankCancel(externalId, {
      amountCents: needsExplicitAmount ? amountCents : undefined,
      receipt: options?.receipt,
    });
    if (!cancel.ok) return { ok: false, error: cancel.error };
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Ошибка Cancel",
    };
  }
}
