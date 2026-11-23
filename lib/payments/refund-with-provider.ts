import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";
import { tbankCancel } from "@/lib/payments/tbank/client";
import { isTbankProviderPaymentId } from "@/lib/payments/tbank/payment-id";

export async function refundProviderPaymentIfNeeded(
  registrationId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const payRows = await db
    .select()
    .from(payments)
    .where(eq(payments.registrationId, registrationId))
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
  if (!externalId) {
    return { ok: true };
  }
  const cancel = await tbankCancel(externalId);
  if (!cancel.ok) {
    return { ok: false, error: cancel.error };
  }
  return { ok: true };
}
