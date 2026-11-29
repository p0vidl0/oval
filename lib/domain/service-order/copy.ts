import {
  clubDate,
  currentClubMonth,
  daysInMonth,
  isValidStartDay,
  monthGenitive,
  monthNominative,
  monthNominativeTitle,
  nextMonthAvailable,
  type StoragePeriodChoice,
  shiftClubMonth,
  storagePrice,
} from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";

export type StoragePayCall =
  | { mode: "hidden" }
  | {
      mode: "direct";
      month: string;
      startDay: 1;
      label: string;
    }
  | { mode: "dialog"; label: string };

/** Кнопка нового заказа хранения: сразу следующий месяц или диалог. */
export function storagePayCallToAction(params: {
  enabled: boolean;
  choices: StoragePeriodChoice[];
  skipDialog: boolean;
  orders: { periodMonth: string }[];
}): StoragePayCall {
  if (!params.enabled || params.choices.length === 0) return { mode: "hidden" };
  if (params.skipDialog) {
    const next = params.choices.find((choice) => choice.key === "next");
    if (!next || next.key !== "next") return { mode: "hidden" };
    return {
      mode: "direct",
      month: next.month,
      startDay: 1,
      label: `Оплатить ${monthNominative(next.month)} · ${formatPriceRub(next.amountCents)}`,
    };
  }
  const current = params.choices.find(
    (choice) => choice.key === "current-full",
  );
  const offersNext = params.choices.some((choice) => choice.key === "next");
  const otherMonthPaid =
    current !== undefined &&
    params.orders.some((order) => order.periodMonth !== current.month);
  if (!offersNext && current && otherMonthPaid) {
    return {
      mode: "dialog",
      label: `Оплатить ${monthNominative(current.month)}`,
    };
  }
  return { mode: "dialog", label: "Оплатить хранение" };
}

export function storageChoiceLabel(choice: StoragePeriodChoice): string {
  if (choice.key === "next") {
    return `${monthNominativeTitle(choice.month)} · ${formatPriceRub(choice.amountCents)}`;
  }
  if (choice.key === "current-full") {
    return `Весь ${monthNominative(choice.month)} · ${formatPriceRub(choice.amountCents)}`;
  }
  return `Часть ${monthGenitive(choice.month)}, с числа`;
}

/** «18–30 ноября · 13 дней · 867 ₽». Сумма та же, что посчитает сервер. */
export function formatStoragePeriodPhrase(params: {
  month: string;
  startDay: number;
  monthPriceCents: number;
}): string | null {
  if (!isValidStartDay(params.month, params.startDay)) return null;
  const endDay = daysInMonth(params.month);
  const days = endDay - params.startDay + 1;
  const amount = storagePrice(params);
  return `${params.startDay}–${endDay} ${monthGenitive(params.month)} · ${ruDays(days)} · ${formatPriceRub(amount)}`;
}

/** «Ноябрь с 18-го» или «Декабрь», если хранение с 1-го. */
export function storageListLeading(order: {
  periodMonth: string | null;
  periodStartsAt: Date | null;
}): string {
  if (!order.periodMonth) return "Хранение";
  const title = monthNominativeTitle(order.periodMonth);
  if (!order.periodStartsAt) return title;
  const start = clubDate(order.periodStartsAt);
  const startMonth = `${start.year}-${pad(start.month)}`;
  if (startMonth !== order.periodMonth || start.day <= 1) return title;
  return `${title} с ${start.day}-го`;
}

/** Период заказа на квитанции: «18–30 ноября». */
export function formatClubDayRange(start: Date, end: Date): string {
  const from = clubDate(start);
  const to = clubDate(end);
  if (from.year === to.year && from.month === to.month) {
    return `${from.day}–${to.day} ${monthGenitive(monthKey(to))}`;
  }
  return `${from.day} ${monthGenitive(monthKey(from))} – ${to.day} ${monthGenitive(monthKey(to))}`;
}

export type StorageReminderOrder = {
  periodMonth: string;
  status: "pending" | "active" | "cancelled" | "refunded";
  periodEndsAt?: Date | null;
};

/**
 * Плашка над лентой для тех, у кого уже было хранение.
 * С 25-го зовёт оплатить следующий месяц, иначе — текущий, если прошлый оплачен.
 */
export function storageFeedReminder(params: {
  now: Date;
  orders: StorageReminderOrder[];
}): { text: string; href: "/cabinet#bike" } | null {
  const current = currentClubMonth(params.now);
  const next = shiftClubMonth(current, 1);
  const previous = shiftClubMonth(current, -1);
  const paid = (month: string) =>
    params.orders.some(
      (order) =>
        order.periodMonth === month &&
        order.status === "active" &&
        storageStillCovers(order, params.now),
    );
  const open = (month: string) =>
    params.orders.some(
      (order) =>
        order.periodMonth === month &&
        (order.status === "pending" || order.status === "active"),
    );

  if (nextMonthAvailable(params.now) && paid(current) && !open(next)) {
    return {
      text: `Хранение до ${daysInMonth(current)} ${monthGenitive(current)}. Оплатить ${monthNominative(next)} →`,
      href: "/cabinet#bike",
    };
  }
  if (paid(previous) && !paid(current)) {
    return {
      text: `Хранение за ${monthNominative(current)} не оплачено →`,
      href: "/cabinet#bike",
    };
  }
  return null;
}

/** Суффикс строки истории. Хранение в историю не попадает. */
export function historyRentalSuffix(
  order: {
    status: "pending" | "active" | "cancelled" | "refunded";
    amountCents: number;
    currency?: string;
  } | null,
): string {
  if (!order) return "";
  if (order.status === "active") {
    return ` · велосипед клуба ${formatPriceRub(order.amountCents, order.currency ?? "RUB")}`;
  }
  if (order.status === "refunded") return " · велосипед клуба — возврат";
  return "";
}

function ruDays(days: number): string {
  const mod10 = days % 10;
  const mod100 = days % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? "день"
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? "дня"
        : "дней";
  return `${days} ${word}`;
}

function monthKey(date: { year: number; month: number }): string {
  return `${date.year}-${pad(date.month)}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function storageStillCovers(order: StorageReminderOrder, now: Date): boolean {
  if (!order.periodEndsAt) return true;
  return order.periodEndsAt.getTime() >= now.getTime();
}
