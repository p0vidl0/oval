import { describe, expect, it } from "vitest";
import {
  currentClubMonth,
  daysInMonth,
  isValidRefundLastDay,
  isValidStartDay,
  nextMonthAvailable,
  storagePeriodBounds,
  storagePeriodOptions,
  storagePrice,
  storageRefundAmount,
} from "@/lib/domain/service-order/pricing";

describe("storagePrice", () => {
  const monthPriceCents = 200_000;

  it("charges the full month from the 1st", () => {
    expect(
      storagePrice({ monthPriceCents, month: "2026-11", startDay: 1 }),
    ).toBe(monthPriceCents);
    expect(
      storagePrice({ monthPriceCents, month: "2027-02", startDay: 1 }),
    ).toBe(monthPriceCents);
  });

  it("prorates the chosen day through the end of the month", () => {
    expect(
      storagePrice({ monthPriceCents, month: "2026-11", startDay: 18 }),
    ).toBe(86_700);
    expect(
      storagePrice({ monthPriceCents, month: "2026-11", startDay: 20 }),
    ).toBe(73_300);
    expect(
      storagePrice({ monthPriceCents, month: "2026-11", startDay: 30 }),
    ).toBe(6_700);
    expect(
      storagePrice({ monthPriceCents, month: "2027-02", startDay: 10 }),
    ).toBe(135_700);
  });

  it("rounds half a ruble up", () => {
    expect(
      storagePrice({ monthPriceCents: 1_500, month: "2026-11", startDay: 30 }),
    ).toBe(100);
  });

  it("rejects a day outside the month", () => {
    expect(isValidStartDay("2026-11", 0)).toBe(false);
    expect(isValidStartDay("2026-11", 31)).toBe(false);
    expect(isValidStartDay("2027-02", 29)).toBe(false);
    expect(isValidStartDay("2024-02", 29)).toBe(true);
    expect(isValidStartDay("2028-02", 29)).toBe(true);
    expect(daysInMonth("2027-02")).toBe(28);
    expect(daysInMonth("2024-02")).toBe(29);
  });
});

describe("club month boundary", () => {
  it("rolls the month at midnight in Omsk", () => {
    expect(currentClubMonth(new Date("2026-11-30T17:59:59Z"))).toBe("2026-11");
    expect(currentClubMonth(new Date("2026-11-30T18:00:00Z"))).toBe("2026-12");
  });

  it("opens the next month on the 25th", () => {
    expect(nextMonthAvailable(new Date("2026-11-24T17:59:00Z"))).toBe(false);
    expect(nextMonthAvailable(new Date("2026-11-24T18:00:00Z"))).toBe(true);
    expect(nextMonthAvailable(new Date("2026-11-30T12:00:00Z"))).toBe(true);
  });
});

describe("storagePeriodOptions", () => {
  const monthPriceCents = 200_000;
  const nov10 = new Date("2026-11-10T04:00:00Z");
  const nov25 = new Date("2026-11-25T04:00:00Z");

  it("offers the current month before the 25th", () => {
    const result = storagePeriodOptions({
      now: nov10,
      orders: [],
      monthPriceCents,
    });
    expect(result.skipDialog).toBe(false);
    expect(result.choices.map((choice) => choice.key)).toEqual([
      "current-full",
      "current-partial",
    ]);
  });

  it("offers next month, then the current month, from the 25th", () => {
    const result = storagePeriodOptions({
      now: nov25,
      orders: [],
      monthPriceCents,
    });
    expect(result.skipDialog).toBe(false);
    expect(result.choices.map((choice) => choice.key)).toEqual([
      "next",
      "current-full",
      "current-partial",
    ]);
    expect(result.choices[0]).toMatchObject({
      month: "2026-12",
      amountCents: monthPriceCents,
    });
  });

  it("hides December when it is already open and November is not", () => {
    const result = storagePeriodOptions({
      now: nov25,
      monthPriceCents,
      orders: [{ periodMonth: "2026-12", status: "active" }],
    });
    expect(result.choices.map((choice) => choice.key)).toEqual([
      "current-full",
      "current-partial",
    ]);
  });

  it("offers only the next month when the current one is paid", () => {
    const result = storagePeriodOptions({
      now: nov25,
      monthPriceCents,
      orders: [{ periodMonth: "2026-11", status: "active" }],
    });
    expect(result.skipDialog).toBe(true);
    expect(result.choices).toEqual([
      {
        key: "next",
        month: "2026-12",
        startDay: 1,
        amountCents: monthPriceCents,
      },
    ]);
  });

  it("drops a month that already has a pending order", () => {
    const result = storagePeriodOptions({
      now: nov10,
      monthPriceCents,
      orders: [{ periodMonth: "2026-11", status: "pending" }],
    });
    expect(result.choices).toEqual([]);
  });

  it("ignores cancelled orders and an unpaid order from a past month", () => {
    const result = storagePeriodOptions({
      now: nov25,
      monthPriceCents,
      orders: [
        { periodMonth: "2026-11", status: "cancelled" },
        { periodMonth: "2026-10", status: "pending" },
      ],
    });
    expect(result.choices.map((choice) => choice.key)).toEqual([
      "next",
      "current-full",
      "current-partial",
    ]);
  });
});

describe("storage refund", () => {
  const from18 = asPeriod(storagePeriodBounds("2026-11", 18));
  const full = asPeriod(storagePeriodBounds("2026-11", 1));

  it("refunds the unused tail of a partial month", () => {
    expect(
      storageRefundAmount({
        order: { amountCents: 86_700, ...from18 },
        lastDay: "2026-11-24",
      }),
    ).toBe(40_000);
  });

  it("covers a full month, the first day and the day before the end", () => {
    expect(
      storageRefundAmount({
        order: { amountCents: 200_000, ...full },
        lastDay: "2026-11-01",
      }),
    ).toBe(193_300);
    expect(
      storageRefundAmount({
        order: { amountCents: 200_000, ...full },
        lastDay: "2026-11-29",
      }),
    ).toBe(6_700);
  });

  it("rounds half a ruble up and never exceeds the paid amount", () => {
    const twoDays = {
      periodStartsAt: new Date("2026-11-18T00:00:00+06:00"),
      periodEndsAt: new Date("2026-11-19T23:59:59+06:00"),
    };
    expect(
      storageRefundAmount({
        order: { amountCents: 300, ...twoDays },
        lastDay: "2026-11-18",
      }),
    ).toBe(200);
    expect(
      storageRefundAmount({
        order: { amountCents: 100, ...twoDays },
        lastDay: "2026-11-18",
      }),
    ).toBe(100);
  });

  it("accepts the period start and the day before the end, not the end itself", () => {
    expect(isValidRefundLastDay(from18, "2026-11-18")).toBe(true);
    expect(isValidRefundLastDay(from18, "2026-11-29")).toBe(true);
    expect(isValidRefundLastDay(from18, "2026-11-30")).toBe(false);
    expect(isValidRefundLastDay(from18, "2026-11-17")).toBe(false);
    expect(
      storageRefundAmount({
        order: { amountCents: 86_700, ...from18 },
        lastDay: "2026-11-30",
      }),
    ).toBeNull();
  });
});

function asPeriod(bounds: { startsAt: Date; endsAt: Date }) {
  return {
    periodStartsAt: bounds.startsAt,
    periodEndsAt: bounds.endsAt,
  };
}
