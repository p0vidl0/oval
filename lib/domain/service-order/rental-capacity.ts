/** Неоплаченная аренда держит место 15 минут после создания. */
export const RENTAL_HOLD_MS = 15 * 60 * 1000;

export type RentalSeatOrder = {
  status: "pending" | "active" | "cancelled" | "refunded";
  createdAt: Date;
};

/** Место занято: оплаченный заказ или pending моложе 15 минут. */
export function rentalSeatHeld(order: RentalSeatOrder, now: Date): boolean {
  if (order.status === "active") return true;
  if (order.status !== "pending") return false;
  return now.getTime() - order.createdAt.getTime() < RENTAL_HOLD_MS;
}

export function countHeldRentalSeats(
  orders: RentalSeatOrder[],
  now: Date,
): number {
  return orders.reduce(
    (sum, order) => sum + (rentalSeatHeld(order, now) ? 1 : 0),
    0,
  );
}
