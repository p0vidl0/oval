import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
import { tbankCancel } from "@/lib/payments/tbank/client";
import { isTbankProviderPaymentId } from "@/lib/payments/tbank/payment-id";

/**
 * Отмена в банке по id платежа. Наличные и перевод банк не трогают.
 * Частичная сумма передаёт Amount и чек; без суммы Cancel возвращает всё.
 * Ошибка банка не меняет БД — её меняет вызывающий код только после `{ ok: true }`.
 */
export async function refundProviderPaymentIfNeeded(
  paymentId: string,
  options?: {
    amountCents?: number;
    receipt?: Record<string, unknown>;
  },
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
    pay.status !== "succeeded" ||
    !isTbankProviderPaymentId(pay.externalId)
  ) {
    return { ok: true };
  }
  const externalId = pay.externalId;
  if (!externalId) return { ok: true };
  const partial =
    options?.amountCents != null && options.amountCents < pay.amountCents;
  try {
    const cancel = await tbankCancel(
      externalId,
      partial
        ? { amountCents: options?.amountCents, receipt: options?.receipt }
        : undefined,
    );
    if (!cancel.ok) return { ok: false, error: cancel.error };
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Ошибка Cancel",
    };
  }
}
