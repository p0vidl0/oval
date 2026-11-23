import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments } from "@/lib/db/schema";

/** Конечный отказ банка: запись остаётся `due`, можно начать новую попытку Init. */
export async function markPaymentFailed(params: {
  paymentId: string;
  provider: string;
  bankStatus?: string;
  clearProviderPayment?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const rows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, params.paymentId))
    .limit(1);
  const payment = rows[0];
  if (!payment) return { ok: false, error: "Payment not found" };
  if (payment.provider !== params.provider) {
    return { ok: false, error: "Provider mismatch" };
  }
  if (payment.status === "succeeded" || payment.status === "cancelled") {
    return { ok: true };
  }
  const meta = { ...(payment.metadata ?? {}) };
  if (params.bankStatus) meta.tbankStatus = params.bankStatus;
  delete meta.tbankPaymentUrl;
  await db
    .update(payments)
    .set({
      status: "failed",
      externalId: params.clearProviderPayment ? null : payment.externalId,
      metadata: meta,
      updatedAt: new Date(),
    })
    .where(eq(payments.id, payment.id));
  return { ok: true };
}
