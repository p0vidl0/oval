import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments, registrations } from "@/lib/db/schema";
import { insertRegistrationEvents } from "@/lib/domain/registration/events";
import { getTrainingPaymentForRegistration } from "@/lib/payments/checkout";
import { refundBundledEquipmentForTrainingPayment } from "@/lib/payments/training-equipment-checkout";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type PaymentRow = typeof payments.$inferSelect;

function fail(message: string): never {
  throw new Error(message);
}

const REFUND_CLAIM_TTL_MS = 5 * 60 * 1000;

export function hasRefundClaim(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  return typeof metadata?.refundClaimedAt === "string";
}

export function isRefundClaimed(
  metadata: Record<string, unknown> | null | undefined,
  now = new Date(),
): boolean {
  if (!hasRefundClaim(metadata)) return false;
  const claimedAt = Date.parse(String(metadata?.refundClaimedAt));
  if (Number.isNaN(claimedAt)) return true;
  return now.getTime() - claimedAt < REFUND_CLAIM_TTL_MS;
}

function refundClaimIdOf(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  return typeof metadata?.refundClaimId === "string"
    ? metadata.refundClaimId
    : null;
}

function withoutRefundClaim(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const next = { ...(metadata ?? {}) };
  delete next.refundClaimedAt;
  delete next.refundClaimId;
  return next;
}

/** Проверяет запись и ставит заявку на возврат до вызова банка. */
export async function claimRefundForRegistration(
  registrationId: string,
): Promise<
  | { kind: "already"; sessionId: string }
  | {
      kind: "ready";
      sessionId: string;
      payment: PaymentRow | null;
      claimId: string | null;
    }
> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(registrations)
      .where(eq(registrations.id, registrationId))
      .for("update");
    const reg = rows[0] ?? fail("Запись не найдена");
    if (reg.paymentState === "refunded") {
      return { kind: "already", sessionId: reg.trainingSessionId };
    }
    if (reg.status !== "active" || reg.paymentState !== "paid") {
      fail("Возврат возможен только по оплаченной записи");
    }

    const pay = await getTrainingPaymentForRegistration(registrationId, tx);
    if (!pay) {
      return {
        kind: "ready",
        sessionId: reg.trainingSessionId,
        payment: null,
        claimId: null,
      };
    }
    const locked = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, pay.id))
      .for("update");
    const payment = locked[0] ?? pay;
    if (isRefundClaimed(payment.metadata)) {
      fail("Возврат уже выполняется");
    }
    const claimedAt = new Date().toISOString();
    const claimId = crypto.randomUUID();
    const metadata = {
      ...withoutRefundClaim(payment.metadata),
      refundClaimedAt: claimedAt,
      refundClaimId: claimId,
    };
    await tx
      .update(payments)
      .set({ metadata, updatedAt: new Date() })
      .where(eq(payments.id, payment.id));
    return {
      kind: "ready",
      sessionId: reg.trainingSessionId,
      payment: { ...payment, metadata },
      claimId,
    };
  });
}

export async function clearRefundClaim(
  paymentId: string,
  claimId: string | null,
) {
  if (!claimId) return;
  await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId))
      .for("update");
    const payment = rows[0];
    if (!payment || refundClaimIdOf(payment.metadata) !== claimId) return;
    await tx
      .update(payments)
      .set({
        metadata: withoutRefundClaim(payment.metadata),
        updatedAt: new Date(),
      })
      .where(eq(payments.id, paymentId));
  });
}

export async function refundRegistrationInTx(
  tx: Tx,
  registrationId: string,
  actorUserId: string | null,
): Promise<string> {
  const rows = await tx
    .select()
    .from(registrations)
    .where(eq(registrations.id, registrationId))
    .for("update");
  const reg = rows[0] ?? fail("Запись не найдена");
  if (reg.status !== "active" || reg.paymentState !== "paid") {
    if (reg.paymentState === "refunded") {
      return reg.trainingSessionId;
    }
    fail("Возврат возможен только по оплаченной записи");
  }

  const now = new Date();
  await tx
    .update(registrations)
    .set({
      status: "cancelled",
      cancelledBy: "admin",
      paymentState: "refunded",
      updatedAt: now,
    })
    .where(eq(registrations.id, registrationId));

  const pay = await getTrainingPaymentForRegistration(registrationId, tx);
  if (pay) {
    await tx
      .update(payments)
      .set({
        status: "cancelled",
        metadata: {
          ...withoutRefundClaim(pay.metadata),
          refundedAt: now.toISOString(),
          refundedBy: actorUserId,
        },
        updatedAt: now,
      })
      .where(eq(payments.id, pay.id));
  }
  await insertRegistrationEvents(tx, [
    {
      registrationId,
      sessionId: reg.trainingSessionId,
      kind: "refunded",
      payload: pay ? { paymentId: pay.id, amountCents: pay.amountCents } : {},
      actorUserId,
    },
  ]);
  if (pay) {
    await refundBundledEquipmentForTrainingPayment(tx, {
      paymentId: pay.id,
      actorUserId,
      now,
    });
  }
  return reg.trainingSessionId;
}
