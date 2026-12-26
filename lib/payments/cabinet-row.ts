import { storageListLeading } from "@/lib/domain/service-order/copy";
import { formatDateStackParts, formatPriceRub } from "@/lib/format/datetime";

type PaymentStatus = "pending" | "succeeded" | "failed" | "cancelled";

export type CabinetPaymentInput = {
  status: PaymentStatus;
  amountCents: number;
  currency: string;
  refundedAmountCents: number;
  metadata?: Record<string, unknown> | null;
} & (
  | { kind: "training"; startsAt: Date; title: string }
  | { kind: "rental"; startsAt: Date | null }
  | {
      kind: "storage";
      periodMonth: string | null;
      periodStartsAt: Date | null;
    }
);

export type CabinetPaymentRow = {
  leading: string;
  title: string;
  status: string;
  variant: "default" | "due" | "cancelled";
  paid: boolean;
};

/** Строка секции «Платежи»: дата слева, статус справа. */
export function cabinetPaymentRow(
  input: CabinetPaymentInput,
): CabinetPaymentRow {
  const price = formatPriceRub(input.amountCents, input.currency);
  const status = cabinetPaymentStatus(input);
  if (input.kind === "training") {
    const withEquipment = input.metadata?.withEquipment === true;
    return {
      leading: formatListDay(input.startsAt),
      title: withEquipment
        ? `${input.title} · с инвентарём · ${price}`
        : `${input.title} · ${price}`,
      ...status,
    };
  }
  if (input.kind === "rental") {
    return {
      leading: input.startsAt ? formatListDay(input.startsAt) : "Аренда",
      title: `Аренда велосипеда · ${price}`,
      ...status,
    };
  }
  return {
    leading: storageListLeading({
      periodMonth: input.periodMonth,
      periodStartsAt: input.periodStartsAt,
    }),
    title: `Хранение · ${price}`,
    ...status,
  };
}

function cabinetPaymentStatus(input: CabinetPaymentInput): {
  status: string;
  variant: CabinetPaymentRow["variant"];
  paid: boolean;
} {
  const refunded = input.refundedAmountCents;
  if (
    input.status === "succeeded" &&
    refunded > 0 &&
    refunded < input.amountCents
  ) {
    return {
      status: `частичный возврат ${formatPriceRub(refunded, input.currency)}`,
      variant: "default",
      paid: false,
    };
  }
  if (
    input.status === "cancelled" &&
    (refunded > 0 || typeof input.metadata?.refundedAt === "string")
  ) {
    return { status: "возврат", variant: "cancelled", paid: false };
  }
  switch (input.status) {
    case "succeeded":
      return { status: "оплачено", variant: "default", paid: true };
    case "pending":
      return { status: "ждёт оплаты", variant: "due", paid: false };
    case "failed":
      return { status: "не прошёл", variant: "due", paid: false };
    case "cancelled":
      return { status: "отменён", variant: "cancelled", paid: false };
  }
}

function formatListDay(date: Date): string {
  const parts = formatDateStackParts(date);
  return `${Number(parts.day)} ${parts.month}`;
}
