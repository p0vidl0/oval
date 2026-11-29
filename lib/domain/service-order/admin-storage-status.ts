import { formatDateStackParts, formatPriceRub } from "@/lib/format/datetime";

type OrderMoney = {
  status: "pending" | "active" | "cancelled" | "refunded";
  amountCents: number;
  currency: string;
  refundedAmountCents: number;
  refundedAt: Date | null;
};

/** Основная строка статуса хранения в админке (полный возврат — с суммой). */
export function storageAdminStatusLabel(
  openLabel: string,
  order: OrderMoney,
): string {
  if (order.status === "refunded") {
    const cents = order.refundedAmountCents || order.amountCents;
    return `Возврат · ${formatPriceRub(cents, order.currency)}`;
  }
  return openLabel;
}

/** Вторая строка под статусом: частичный возврат при активном заказе. */
export function storageAdminRefundCaption(order: OrderMoney): string | null {
  if (order.status !== "active" || order.refundedAmountCents <= 0) {
    return null;
  }
  const amount = formatPriceRub(order.refundedAmountCents, order.currency);
  if (!order.refundedAt) return `Возврат ${amount}`;
  const parts = formatDateStackParts(order.refundedAt);
  return `Возврат ${amount} · ${Number(parts.day)} ${parts.month}`;
}
