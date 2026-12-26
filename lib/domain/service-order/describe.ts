import {
  clubDate,
  daysInMonth,
  isPendingStorageLapsed,
  monthNominative,
} from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";

export type ServiceOrderViewer = "participant" | "staff";

export type ServiceOrderActions = {
  /** Участник: перейти к оплате уже созданного заказа. */
  payOnline: boolean;
  /** До оплаты: участник снимает свой заказ, тренер — любой. */
  cancel: boolean;
  /** Тренер: принять наличные или перевод. */
  markPaid: boolean;
  /** Тренер: возврат. После частичного возврата повторно нельзя. */
  refund: boolean;
};

export type ServiceOrderView = {
  label: string;
  variant: "default" | "due" | "cancelled";
  actions: ServiceOrderActions;
};

export type DescribeServiceOrderInput = {
  order: {
    kind: "storage" | "rental";
    status: "pending" | "active" | "cancelled" | "refunded";
    amountCents: number;
    periodMonth: string | null;
    periodEndsAt: Date | null;
    refundedAmountCents: number;
    cancelledBy:
      | "user"
      | "admin"
      | "session_cancelled"
      | "registration_cancelled"
      | null;
  };
  session?: { status: "scheduled" | "cancelled" } | null;
  viewer: ServiceOrderViewer;
  now: Date;
};

const NO_ACTIONS: ServiceOrderActions = {
  payOnline: false,
  cancel: false,
  markPaid: false,
  refund: false,
};

/** Заказ инвентаря внутри платежа тренировки: отдельных действий нет. */
export function withoutServiceOrderActions(
  view: ServiceOrderView,
): ServiceOrderView {
  return { ...view, actions: NO_ACTIONS };
}

/**
 * Подпись, цвет и действия заказа. Экраны и сервис не сравнивают статусы сами.
 */
export function describeServiceOrder(
  input: DescribeServiceOrderInput,
): ServiceOrderView {
  const lapsed = isPendingStorageLapsed(input.order, input.now);
  if (lapsed) {
    return {
      label: "Не оплачен",
      variant: "cancelled",
      actions: NO_ACTIONS,
    };
  }
  if (input.order.status === "cancelled" || input.order.status === "refunded") {
    return {
      label: closedLabel(input),
      variant: "cancelled",
      actions: NO_ACTIONS,
    };
  }

  const payable =
    input.order.status === "pending" && input.session?.status !== "cancelled";
  const staff = input.viewer === "staff";
  return {
    label: openLabel(input),
    variant: input.order.status === "pending" ? "due" : "default",
    actions: {
      payOnline: payable && !staff,
      cancel: payable,
      markPaid: payable && staff,
      refund:
        staff &&
        input.order.status === "active" &&
        input.order.refundedAmountCents === 0,
    },
  };
}

function closedLabel(input: DescribeServiceOrderInput): string {
  if (input.order.status === "refunded") {
    return input.viewer === "participant" ? "Возврат оформлен" : "Возврат";
  }
  switch (input.order.cancelledBy) {
    case "user":
      return input.viewer === "participant"
        ? "Отменён вами"
        : "Отменил участник";
    case "admin":
      return "Отменён клубом";
    case "session_cancelled":
      return "Тренировка отменена";
    case "registration_cancelled":
      return "Запись отменена";
    default:
      return "Отменён";
  }
}

function openLabel(input: DescribeServiceOrderInput): string {
  const { order } = input;
  if (order.kind === "rental") {
    return order.status === "active"
      ? "Велосипед клуба оплачен"
      : "Ждёт оплаты";
  }
  const month = monthName(order.periodMonth);
  if (order.status === "pending") {
    const title = month.charAt(0).toUpperCase() + month.slice(1);
    return `${title} ждёт оплаты · ${formatPriceRub(order.amountCents)}`;
  }
  const shortened = shortenedEndDay(order);
  if (shortened !== null) {
    return `Оплачено · ${month} до ${shortened}-го`;
  }
  return `Оплачено · ${month}`;
}

function shortenedEndDay(
  order: DescribeServiceOrderInput["order"],
): number | null {
  if (!order.periodMonth || !order.periodEndsAt) return null;
  const end = clubDate(order.periodEndsAt);
  const endMonth = `${end.year}-${String(end.month).padStart(2, "0")}`;
  if (
    endMonth !== order.periodMonth ||
    end.day < daysInMonth(order.periodMonth)
  ) {
    return end.day;
  }
  return null;
}

function monthName(month: string | null): string {
  if (!month) return "месяц";
  return monthNominative(month);
}
