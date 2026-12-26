/** Неоплаченная аренда держит место 15 минут после создания. */
export const RENTAL_HOLD_MS = 15 * 60 * 1000;

export type RentalSeatOrder = {
  id?: string;
  status: "pending" | "active" | "cancelled" | "refunded";
  createdAt: Date;
};

export type RentalSeatHoldContext = {
  /** Pending-заказы, удерживаемые неоплаченным платежом за тренировку. */
  paymentHeldOrderIds: ReadonlySet<string>;
};

/** Место занято: active, pending с оплатой тренировки или pending моложе 15 минут. */
export function rentalSeatHeld(
  order: RentalSeatOrder,
  now: Date,
  ctx?: RentalSeatHoldContext,
): boolean {
  if (order.status === "active") return true;
  if (order.status !== "pending") return false;
  if (order.id && ctx?.paymentHeldOrderIds.has(order.id)) return true;
  return now.getTime() - order.createdAt.getTime() < RENTAL_HOLD_MS;
}

export function countHeldRentalSeats(
  orders: RentalSeatOrder[],
  now: Date,
  ctx?: RentalSeatHoldContext,
): number {
  return orders.reduce(
    (sum, order) => sum + (rentalSeatHeld(order, now, ctx) ? 1 : 0),
    0,
  );
}
