import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
import { tbankCancel } from "@/lib/payments/tbank/client";
import { isTbankProviderPaymentId } from "@/lib/payments/tbank/payment-id";

export function readStaleTbankPaymentIds(
  metadata: Record<string, unknown> | null | undefined,
): string[] {
  const raw = metadata?.staleTbankPaymentIds;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (id): id is string =>
      typeof id === "string" && isTbankProviderPaymentId(id),
  );
}

export function rememberStaleTbankPaymentId(
  metadata: Record<string, unknown>,
  providerPaymentId: string | null | undefined,
): Record<string, unknown> {
  if (!isTbankProviderPaymentId(providerPaymentId) || !providerPaymentId) {
    return metadata;
  }
  const ids = readStaleTbankPaymentIds(metadata);
  if (ids.includes(providerPaymentId)) return metadata;
  return { ...metadata, staleTbankPaymentIds: [...ids, providerPaymentId] };
}

export function isStaleTbankProviderPayment(
  payment: {
    externalId: string | null;
    metadata: Record<string, unknown> | null;
  },
  providerPaymentId: string,
): boolean {
  if (readStaleTbankPaymentIds(payment.metadata).includes(providerPaymentId)) {
    return true;
  }
  return Boolean(
    payment.externalId && payment.externalId !== providerPaymentId,
  );
}

/** Закрывает в банке формы, которые больше не соответствуют текущей сумме. */
export async function closeStaleTbankCheckouts(
  paymentId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  const payment = rows[0];
  if (!payment || payment.provider !== "tbank") return { ok: true };
  for (const staleId of readStaleTbankPaymentIds(payment.metadata)) {
    const cancel = await tbankCancel(staleId);
    if (!cancel.ok) {
      console.warn(
        "[tbank] stale Cancel failed",
        paymentId,
        staleId,
        cancel.error,
      );
    }
  }
  return { ok: true };
}

/** Возврат списания по устаревшей или чужой сумме. Локальный платёж не трогаем. */
export async function reverseStaleTbankCapture(params: {
  providerPaymentId: string;
  amountCents?: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const cancel = await tbankCancel(params.providerPaymentId, {
      amountCents: params.amountCents,
    });
    if (!cancel.ok) return cancel;
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Ошибка Cancel",
    };
  }
}
