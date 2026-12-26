import { eq } from "drizzle-orm";
import type { db } from "@/lib/db/client";
import { payments, registrations } from "@/lib/db/schema";
import { insertRegistrationEvents } from "@/lib/domain/registration/events";
import { getTrainingPaymentForRegistration } from "@/lib/payments/checkout";
import { refundBundledEquipmentForTrainingPayment } from "@/lib/payments/training-equipment-checkout";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function fail(message: string): never {
  throw new Error(message);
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
          ...(pay.metadata ?? {}),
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
