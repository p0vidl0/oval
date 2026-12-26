/**
 * Можно ли перевести заказ услуги в active при оплате.
 * Без auth и revalidate.
 */
import { and, eq, inArray } from "drizzle-orm";
import { insertServiceOrderEvents } from "@/lib/bike-services/events";
import type { db } from "@/lib/db/client";
import { registrations, serviceOrders, serviceTariffs } from "@/lib/db/schema";
import { isPendingStorageLapsed } from "@/lib/domain/service-order/pricing";
import { countHeldRentalSeats } from "@/lib/domain/service-order/rental-capacity";
import { loadRentalSeatHoldContextTx } from "@/lib/payments/training-equipment-checkout";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type OrderRow = typeof serviceOrders.$inferSelect;

export async function closeLapsedPendingStorageOrders(
  tx: Tx,
  params: { userId: string; now: Date; periodMonth?: string },
): Promise<number> {
  const filters = [
    eq(serviceOrders.userId, params.userId),
    eq(serviceOrders.kind, "storage"),
    eq(serviceOrders.status, "pending"),
  ];
  if (params.periodMonth) {
    filters.push(eq(serviceOrders.periodMonth, params.periodMonth));
  }
  const rows = await tx
    .select()
    .from(serviceOrders)
    .where(and(...filters))
    .for("update");
  const lapsed = rows.filter((order) =>
    isPendingStorageLapsed(order, params.now),
  );
  if (lapsed.length === 0) return 0;
  const ids = lapsed.map((order) => order.id);
  await tx
    .update(serviceOrders)
    .set({
      status: "cancelled",
      cancelledBy: "admin",
      updatedAt: params.now,
    })
    .where(inArray(serviceOrders.id, ids));
  await insertServiceOrderEvents(
    tx,
    lapsed.map((order) => ({
      orderId: order.id,
      kind: "cancelled" as const,
      actorUserId: null,
      payload: { cancelledBy: "admin", reason: "lapsed" },
    })),
  );
  return lapsed.length;
}

export async function lockServiceOrderForPayment(
  tx: Tx,
  orderId: string,
): Promise<OrderRow | null> {
  const rows = await tx
    .select()
    .from(serviceOrders)
    .where(eq(serviceOrders.id, orderId))
    .for("update");
  return rows[0] ?? null;
}

export async function validateServiceOrderPayment(
  tx: Tx,
  order: OrderRow,
  now: Date,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (order.status === "active") {
    return { ok: true };
  }
  if (order.status !== "pending") {
    return { ok: false, error: "Заказ недоступен для оплаты" };
  }
  if (order.kind === "storage" && isPendingStorageLapsed(order, now)) {
    return { ok: false, error: "Срок оплаты хранения истёк" };
  }
  if (order.kind === "rental") {
    const rental = await assertRentalPayable(tx, order, now);
    if (!rental.ok) return rental;
  }
  return { ok: true };
}

async function assertRentalPayable(
  tx: Tx,
  order: OrderRow,
  now: Date,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!order.trainingSessionId) {
    return { ok: false, error: "У аренды нет тренировки" };
  }
  const registration = await tx
    .select({ id: registrations.id })
    .from(registrations)
    .where(
      and(
        eq(registrations.userId, order.userId),
        eq(registrations.trainingSessionId, order.trainingSessionId),
        eq(registrations.status, "active"),
      ),
    )
    .limit(1);
  if (!registration[0]) {
    return {
      ok: false,
      error: "Аренда доступна только при записи на тренировку",
    };
  }
  const tariffRows = await tx
    .select()
    .from(serviceTariffs)
    .where(eq(serviceTariffs.kind, "rental"))
    .limit(1);
  const tariff = tariffRows[0];
  if (tariff?.rentalCapacity == null) return { ok: true };
  const open = await tx
    .select({
      id: serviceOrders.id,
      status: serviceOrders.status,
      createdAt: serviceOrders.createdAt,
    })
    .from(serviceOrders)
    .where(
      and(
        eq(serviceOrders.trainingSessionId, order.trainingSessionId),
        eq(serviceOrders.kind, "rental"),
        inArray(serviceOrders.status, ["pending", "active"]),
      ),
    );
  const others = open.filter((row) => row.id !== order.id);
  const seatCtx = await loadRentalSeatHoldContextTx(
    tx,
    order.trainingSessionId,
  );
  const seatsAfterPay = countHeldRentalSeats(others, now, seatCtx) + 1;
  if (seatsAfterPay > tariff.rentalCapacity) {
    return { ok: false, error: "Велосипедов клуба не осталось" };
  }
  return { ok: true };
}

/** Заказ «открыт» для merge-конфликта: не просроченное хранение. */
export function isOpenServiceOrderForMerge(
  order: OrderRow,
  now: Date,
): boolean {
  if (order.status !== "pending" && order.status !== "active") return false;
  if (
    order.kind === "storage" &&
    order.status === "pending" &&
    isPendingStorageLapsed(order, now)
  ) {
    return false;
  }
  return true;
}
