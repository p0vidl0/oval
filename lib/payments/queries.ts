import { desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db/client";
import {
  payments,
  registrations,
  serviceOrders,
  trainingSessions,
} from "@/lib/db/schema";

const rentalSession = alias(trainingSessions, "rental_session");

type PaymentRow = typeof payments.$inferSelect;
type RegistrationRow = typeof registrations.$inferSelect;
type SessionRow = typeof trainingSessions.$inferSelect;
type OrderRow = typeof serviceOrders.$inferSelect;

export type UserPayment =
  | {
      kind: "training";
      payment: PaymentRow;
      registration: RegistrationRow;
      session: SessionRow;
    }
  | {
      kind: "storage";
      payment: PaymentRow;
      order: OrderRow;
    }
  | {
      kind: "rental";
      payment: PaymentRow;
      order: OrderRow;
      session: SessionRow | null;
    };

export async function listUserPayments(userId: string): Promise<UserPayment[]> {
  const rows = await paymentQuery()
    .where(eq(payments.userId, userId))
    .orderBy(desc(payments.createdAt));
  return rows.flatMap((row) => {
    const mapped = mapPayment(row);
    return mapped ? [mapped] : [];
  });
}

export async function getPaymentForUser(
  paymentId: string,
  userId: string,
): Promise<UserPayment | null> {
  const rows = await paymentQuery().where(eq(payments.id, paymentId)).limit(1);
  const row = rows[0];
  if (!row || row.payment.userId !== userId) return null;
  return mapPayment(row);
}

function paymentQuery() {
  return db
    .select({
      payment: payments,
      registration: registrations,
      session: trainingSessions,
      order: serviceOrders,
      rentalSession,
    })
    .from(payments)
    .leftJoin(registrations, eq(payments.registrationId, registrations.id))
    .leftJoin(
      trainingSessions,
      eq(registrations.trainingSessionId, trainingSessions.id),
    )
    .leftJoin(serviceOrders, eq(payments.serviceOrderId, serviceOrders.id))
    .leftJoin(
      rentalSession,
      eq(serviceOrders.trainingSessionId, rentalSession.id),
    );
}

function mapPayment(row: {
  payment: PaymentRow;
  registration: RegistrationRow | null;
  session: SessionRow | null;
  order: OrderRow | null;
  rentalSession: SessionRow | null;
}): UserPayment | null {
  const { payment } = row;
  if (payment.kind === "training" && row.registration && row.session) {
    return {
      kind: "training",
      payment,
      registration: row.registration,
      session: row.session,
    };
  }
  if (payment.kind === "storage" && row.order) {
    return { kind: "storage", payment, order: row.order };
  }
  if (payment.kind === "rental" && row.order) {
    return {
      kind: "rental",
      payment,
      order: row.order,
      session: row.rentalSession,
    };
  }
  return null;
}
