import { clubDate } from "@/lib/domain/service-order/pricing";
import { formatDayMonthRu } from "@/lib/format/datetime";
import { formatTbankTrainingItemName } from "@/lib/payments/tbank/item-name";

const MONTHS = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];

export type PaymentPurposeInput =
  | {
      kind: "training";
      registrationId: string;
      session: { id: string; title: string; startsAt: Date };
      withEquipment?: boolean;
    }
  | {
      kind: "storage";
      orderId: string;
      periodMonth: string;
    }
  | {
      kind: "rental";
      orderId: string;
      session: { id: string; title: string; startsAt: Date } | null;
    };

export type PaymentPurpose = {
  /** Заголовок на странице и в списке. */
  title: string;
  /** Название позиции в чеке. */
  receiptItemName: string;
  /** Поле Description в Init. */
  description: string;
  /** Куда Т-Банк возвращает браузер. */
  returnPath: string;
  /** Куда ведёт ссылка в админке. */
  adminHref: string;
};

export function paymentPurposeForOrder(input: {
  order: {
    id: string;
    kind: "storage" | "rental";
    periodMonth: string | null;
  };
  session: { id: string; title: string; startsAt: Date } | null;
}): PaymentPurpose {
  if (input.order.kind === "storage") {
    return paymentPurpose({
      kind: "storage",
      orderId: input.order.id,
      periodMonth: input.order.periodMonth ?? "",
    });
  }
  return paymentPurpose({
    kind: "rental",
    orderId: input.order.id,
    session: input.session,
  });
}

export function paymentPurpose(input: PaymentPurposeInput): PaymentPurpose {
  if (input.kind === "training") {
    const base = formatTbankTrainingItemName(
      input.session.title,
      input.session.startsAt,
    );
    const item = input.withEquipment ? `Тренировка с инвентарём ${base}` : base;
    return {
      title: item,
      receiptItemName: item,
      description: input.withEquipment
        ? `Оплата тренировки с инвентарём: ${base}`
        : `Оплата тренировки: ${base}`,
      returnPath: `/cabinet/pay/${input.registrationId}`,
      adminHref: `/admin/sessions/${input.session.id}`,
    };
  }
  if (input.kind === "storage") {
    const title = `Хранение велосипеда, ${monthYear(input.periodMonth)}`;
    return {
      title,
      receiptItemName: title,
      description: title,
      returnPath: `/cabinet/pay/service/${input.orderId}`,
      adminHref: `/admin/bikes?month=${input.periodMonth}`,
    };
  }
  const when = input.session
    ? `${formatDayMonthRu(input.session.startsAt)} ${input.session.title.trim()}`
    : "тренировка";
  const title = `Аренда велосипеда ${when}`;
  return {
    title,
    receiptItemName: title,
    description: title,
    returnPath: `/cabinet/pay/service/${input.orderId}`,
    adminHref: input.session
      ? `/admin/sessions/${input.session.id}`
      : "/admin/bikes",
  };
}

/** Префикс позиции чека для полного возврата услуги. */
export function serviceRefundReceiptItemName(purchaseItemName: string): string {
  return `Возврат: ${purchaseItemName}`;
}

/** «Возврат: хранение велосипеда, ноябрь 25–30». Даты — дни возврата, не весь заказ. */
export function storageRefundItemName(from: Date, to: Date): string {
  const start = clubDate(from);
  const end = clubDate(to);
  const month = MONTHS[start.month - 1] ?? "";
  return `Возврат: хранение велосипеда, ${month} ${start.day}–${end.day}`;
}

function monthYear(month: string): string {
  const [year, monthNumber] = month.split("-");
  const name = MONTHS[Number(monthNumber) - 1] ?? month;
  return `${name} ${year}`;
}
