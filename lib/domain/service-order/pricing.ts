/** Календарь клуба: Asia/Omsk, без перехода на летнее время (UTC+6). */

const CLUB_OFFSET_MS = 6 * 60 * 60 * 1000;

export type ClubDate = { year: number; month: number; day: number };

export type StorageOrderSnapshot = {
  periodMonth: string;
  status: "pending" | "active" | "cancelled" | "refunded";
  periodEndsAt?: Date | null;
};

export type StoragePeriodChoice =
  | {
      key: "next" | "current-full";
      month: string;
      startDay: 1;
      amountCents: number;
    }
  | {
      key: "current-partial";
      month: string;
      defaultStartDay: number;
      minStartDay: 1;
      maxStartDay: number;
    };

const MONTH_RE = /^(\d{4})-(\d{2})$/;

export function clubDate(now: Date): ClubDate {
  const shifted = new Date(now.getTime() + CLUB_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

export function clubDayKey(now: Date): string {
  const { year, month, day } = clubDate(now);
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function currentClubMonth(now: Date): string {
  const { year, month } = clubDate(now);
  return `${year}-${pad(month)}`;
}

export function shiftClubMonth(month: string, delta: number): string {
  const parsed = parseMonth(month);
  if (!parsed) throw new Error(`Некорректный месяц: ${month}`);
  const shifted = new Date(Date.UTC(parsed.year, parsed.month - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}`;
}

/** Следующий месяц целиком доступен с 25-го числа. */
export function nextMonthAvailable(now: Date): boolean {
  return clubDate(now).day >= 25;
}

export function daysInMonth(month: string): number {
  const parsed = parseMonth(month);
  if (!parsed) throw new Error(`Некорректный месяц: ${month}`);
  return new Date(Date.UTC(parsed.year, parsed.month, 0)).getUTCDate();
}

const MONTHS_NOM = [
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

const MONTHS_GEN = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];

export function monthNominative(month: string): string {
  const parsed = parseMonth(month);
  if (!parsed) return month;
  return MONTHS_NOM[parsed.month - 1] ?? month;
}

export function monthGenitive(month: string): string {
  const parsed = parseMonth(month);
  if (!parsed) return month;
  return MONTHS_GEN[parsed.month - 1] ?? month;
}

export function monthNominativeTitle(month: string): string {
  const name = monthNominative(month);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function isValidStartDay(month: string, startDay: number): boolean {
  if (!parseMonth(month) || !Number.isInteger(startDay)) return false;
  return startDay >= 1 && startDay <= daysInMonth(month);
}

/**
 * Цена хранения. `startDay = 1` — полная цена месяца.
 * Иначе обычное округление до рубля по дням с `startDay` по конец месяца.
 */
export function storagePrice(params: {
  monthPriceCents: number;
  month: string;
  startDay: number;
}): number {
  if (!isValidStartDay(params.month, params.startDay)) {
    throw new Error("Некорректный день начала хранения");
  }
  if (params.startDay === 1) return params.monthPriceCents;
  const dim = daysInMonth(params.month);
  const days = dim - params.startDay + 1;
  const rubles = params.monthPriceCents / 100;
  return Math.round((rubles * days) / dim) * 100;
}

/** С выбранного числа 00:00 до последнего дня месяца 23:59:59, Asia/Omsk. */
export function storagePeriodBounds(
  month: string,
  startDay: number,
): { startsAt: Date; endsAt: Date } {
  if (!isValidStartDay(month, startDay)) {
    throw new Error("Некорректный день начала хранения");
  }
  const endDay = daysInMonth(month);
  return {
    startsAt: clubMoment(month, startDay, "00:00:00"),
    endsAt: clubMoment(month, endDay, "23:59:59"),
  };
}

export function endOfClubDay(dayKey: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!match) throw new Error(`Некорректный день: ${dayKey}`);
  return clubMoment(dayKey.slice(0, 7), Number(match[3]), "23:59:59");
}

/**
 * Варианты диалога «За какой период?».
 * Незакрытый заказ (pending или active) убирает месяц.
 * Неоплаченный заказ за уже прошедший месяц месяц не занимает.
 * Один вариант «следующий месяц» — диалог не нужен.
 */
export function storagePeriodOptions(params: {
  now: Date;
  orders: StorageOrderSnapshot[];
  monthPriceCents: number;
}): { choices: StoragePeriodChoice[]; skipDialog: boolean } {
  const current = currentClubMonth(params.now);
  const next = shiftClubMonth(current, 1);
  const blocking = new Set(
    params.orders
      .filter((order) => blocksStorageMonth(order, current, params.now))
      .map((order) => order.periodMonth),
  );
  const choices: StoragePeriodChoice[] = [];
  if (nextMonthAvailable(params.now) && !blocking.has(next)) {
    choices.push({
      key: "next",
      month: next,
      startDay: 1,
      amountCents: params.monthPriceCents,
    });
  }
  if (!blocking.has(current)) {
    const today = clubDate(params.now).day;
    choices.push({
      key: "current-full",
      month: current,
      startDay: 1,
      amountCents: params.monthPriceCents,
    });
    choices.push({
      key: "current-partial",
      month: current,
      defaultStartDay: today,
      minStartDay: 1,
      maxStartDay: daysInMonth(current),
    });
  }
  return {
    choices,
    skipDialog: choices.length === 1 && choices[0]?.key === "next",
  };
}

/** Неоплаченный заказ хранения после конца периода — как отменённый, без записи в БД. */
export function isPendingStorageLapsed(
  order: {
    kind: "storage" | "rental";
    status: StorageOrderSnapshot["status"];
    periodEndsAt: Date | null;
  },
  now: Date,
): boolean {
  return (
    order.kind === "storage" &&
    order.status === "pending" &&
    order.periodEndsAt !== null &&
    order.periodEndsAt.getTime() < now.getTime()
  );
}

export function isValidRefundLastDay(
  order: { periodStartsAt: Date; periodEndsAt: Date },
  lastDay: string,
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return false;
  const start = clubDayKey(order.periodStartsAt);
  const end = clubDayKey(order.periodEndsAt);
  return lastDay >= start && lastDay < end;
}

/**
 * Частичный возврат: дни после `lastDay` до конца периода включительно.
 * Округление до рубля от фактически оплаченной суммы, не больше неё.
 */
export function storageRefundAmount(params: {
  order: {
    amountCents: number;
    periodStartsAt: Date;
    periodEndsAt: Date;
  };
  lastDay: string;
}): number | null {
  if (!isValidRefundLastDay(params.order, params.lastDay)) return null;
  const start = clubDayKey(params.order.periodStartsAt);
  const end = clubDayKey(params.order.periodEndsAt);
  const periodDays = inclusiveDays(start, end);
  const refundDays = inclusiveDays(shiftDayKey(params.lastDay, 1), end);
  if (periodDays <= 0 || refundDays <= 0) return null;
  const rubles = params.order.amountCents / 100;
  const refunded = Math.round((rubles * refundDays) / periodDays) * 100;
  return Math.min(Math.max(refunded, 0), params.order.amountCents);
}

function blocksStorageMonth(
  order: StorageOrderSnapshot,
  currentMonth: string,
  now: Date,
): boolean {
  if (order.status !== "pending" && order.status !== "active") return false;
  if (order.status === "pending" && order.periodMonth < currentMonth) {
    return false;
  }
  if (
    order.status === "pending" &&
    order.periodEndsAt &&
    order.periodEndsAt.getTime() < now.getTime()
  ) {
    return false;
  }
  return true;
}

function parseMonth(month: string): { year: number; month: number } | null {
  const match = MONTH_RE.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) return null;
  return { year, month: monthNumber };
}

function clubMoment(month: string, day: number, time: string): Date {
  return new Date(`${month}-${pad(day)}T${time}+06:00`);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function inclusiveDays(fromKey: string, toKey: string): number {
  const from = Date.parse(`${fromKey}T00:00:00+06:00`);
  const to = Date.parse(`${toKey}T00:00:00+06:00`);
  return Math.round((to - from) / 86_400_000) + 1;
}

function shiftDayKey(dayKey: string, delta: number): string {
  const start = Date.parse(`${dayKey}T00:00:00+06:00`);
  return clubDayKey(new Date(start + delta * 86_400_000));
}
