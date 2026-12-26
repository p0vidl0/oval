import {
  clubDate,
  clubDayKey,
  currentClubMonth,
  daysInMonth,
  endOfClubDay,
  shiftClubMonth,
  storagePeriodBounds,
  storagePrice,
  storageRefundAmount,
} from "@/lib/domain/service-order/pricing";
import { storageRefundItemName } from "@/lib/payments/purpose";

export const STORAGE_MONTH_PRICE_CENTS = 200_000;

/** Утро по Asia/Omsk в текущий клубный день. */
export function integrationNow(): Date {
  const key = clubDayKey(new Date());
  return new Date(`${key}T10:00:00+06:00`);
}

export function clubMorning(day: number, ref: Date): Date {
  const month = currentClubMonth(ref);
  const dim = daysInMonth(month);
  const d = Math.min(Math.max(1, day), dim);
  return new Date(`${month}-${String(d).padStart(2, "0")}T10:00:00+06:00`);
}

export function daysAfter(now: Date, days: number): Date {
  return new Date(now.getTime() + days * 86_400_000);
}

export function shiftClubDayKey(dayKey: string, deltaDays: number): string {
  const ms = Date.parse(`${dayKey}T12:00:00+06:00`) + deltaDays * 86_400_000;
  return clubDayKey(new Date(ms));
}

export function whenNextMonthOpen(ref: Date): Date {
  const { day } = clubDate(ref);
  if (day >= 25) return ref;
  return clubMorning(25, ref);
}

function partialStartDay(now: Date): number {
  const { day } = clubDate(now);
  const month = currentClubMonth(now);
  const dim = daysInMonth(month);
  return Math.min(dim - 7, Math.max(2, day));
}

export function storagePartialFixture(now = integrationNow()) {
  const month = currentClubMonth(now);
  const startDay = partialStartDay(now);
  const amountCents = storagePrice({
    monthPriceCents: STORAGE_MONTH_PRICE_CENTS,
    month,
    startDay,
  });
  const bounds = storagePeriodBounds(month, startDay);
  return { now, month, startDay, amountCents, ...bounds };
}

export function storageFullMonthFixture(now = integrationNow()) {
  const month = currentClubMonth(now);
  const amountCents = STORAGE_MONTH_PRICE_CENTS;
  const bounds = storagePeriodBounds(month, 1);
  return { now, month, startDay: 1 as const, amountCents, ...bounds };
}

export function pickPartialRefundLastDay(order: {
  amountCents: number;
  periodStartsAt: Date;
  periodEndsAt: Date;
}): { lastDay: string; amountCents: number } {
  const endKey = clubDayKey(order.periodEndsAt);
  const startKey = clubDayKey(order.periodStartsAt);
  let cursor = shiftClubDayKey(endKey, -1);
  while (cursor >= startKey) {
    const amountCents = storageRefundAmount({ order, lastDay: cursor });
    if (
      amountCents !== null &&
      amountCents > 0 &&
      amountCents < order.amountCents
    ) {
      return { lastDay: cursor, amountCents };
    }
    cursor = shiftClubDayKey(cursor, -1);
  }
  throw new Error("Не удалось подобрать lastDay для частичного возврата");
}

export function partialRefundReceiptName(
  lastDay: string,
  periodEndsAt: Date,
): string {
  const from = new Date(Date.parse(`${lastDay}T00:00:00+06:00`) + 86_400_000);
  return storageRefundItemName(from, periodEndsAt);
}

export function dayAfterClubDay(dayKey: string): Date {
  return new Date(Date.parse(`${dayKey}T00:00:00+06:00`) + 86_400_000);
}

/** Конец периода в прошлом относительно реальных часов (для lapsed / merge). */
export function storageLapsedPeriodEnd(ref = new Date()): Date {
  return endOfClubDay(shiftClubDayKey(clubDayKey(ref), -2));
}

export { clubDayKey, currentClubMonth, endOfClubDay, shiftClubMonth };
