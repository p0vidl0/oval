import { describe, expect, it } from "vitest";
import {
  formatClubDayRange,
  formatStoragePeriodPhrase,
  historyRentalSuffix,
  storageChoiceLabel,
  storageListLeading,
  storagePayCallToAction,
} from "@/lib/domain/service-order/copy";
import {
  storagePeriodBounds,
  storagePeriodOptions,
} from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";

const monthPriceCents = 200_000;
const price = formatPriceRub(monthPriceCents);
const nov10 = new Date("2026-11-10T04:00:00Z");
const nov25 = new Date("2026-11-25T04:00:00Z");

describe("storage period copy", () => {
  it("describes a partial month with the server price", () => {
    expect(
      formatStoragePeriodPhrase({
        month: "2026-11",
        startDay: 18,
        monthPriceCents,
      }),
    ).toBe(`18–30 ноября · 13 дней · ${formatPriceRub(86_700)}`);
    expect(
      formatStoragePeriodPhrase({
        month: "2026-11",
        startDay: 30,
        monthPriceCents,
      }),
    ).toBe(`30–30 ноября · 1 день · ${formatPriceRub(6_700)}`);
    expect(
      formatStoragePeriodPhrase({
        month: "2027-02",
        startDay: 10,
        monthPriceCents,
      }),
    ).toBe(`10–28 февраля · 19 дней · ${formatPriceRub(135_700)}`);
    expect(
      formatStoragePeriodPhrase({
        month: "2026-11",
        startDay: 31,
        monthPriceCents,
      }),
    ).toBeNull();
  });

  it("labels the dialog choices in order", () => {
    const { choices } = storagePeriodOptions({
      now: nov25,
      orders: [],
      monthPriceCents,
    });
    expect(choices.map(storageChoiceLabel)).toEqual([
      `Декабрь · ${price}`,
      `Весь ноябрь · ${price}`,
      "Часть ноября, с числа",
    ]);
  });

  it("names a storage order from its start day", () => {
    const from18 = storagePeriodBounds("2026-11", 18);
    const full = storagePeriodBounds("2026-12", 1);
    expect(
      storageListLeading({
        periodMonth: "2026-11",
        periodStartsAt: from18.startsAt,
      }),
    ).toBe("Ноябрь с 18-го");
    expect(
      storageListLeading({
        periodMonth: "2026-12",
        periodStartsAt: full.startsAt,
      }),
    ).toBe("Декабрь");
    expect(formatClubDayRange(from18.startsAt, from18.endsAt)).toBe(
      "18–30 ноября",
    );
  });
});

describe("storagePayCallToAction", () => {
  it("opens the dialog before the 25th", () => {
    const period = storagePeriodOptions({
      now: nov10,
      orders: [],
      monthPriceCents,
    });
    expect(
      storagePayCallToAction({
        enabled: true,
        choices: period.choices,
        skipDialog: period.skipDialog,
        orders: [],
      }),
    ).toEqual({ mode: "dialog", label: "Оплатить хранение" });
  });

  it("pays the next month directly once the current one is paid", () => {
    const orders = [{ periodMonth: "2026-11", status: "active" as const }];
    const period = storagePeriodOptions({
      now: nov25,
      orders,
      monthPriceCents,
    });
    expect(
      storagePayCallToAction({
        enabled: true,
        choices: period.choices,
        skipDialog: period.skipDialog,
        orders,
      }),
    ).toEqual({
      mode: "direct",
      month: "2026-12",
      startDay: 1,
      label: `Оплатить декабрь · ${price}`,
    });
  });

  it("offers the current month without the already paid next one", () => {
    const orders = [{ periodMonth: "2026-12", status: "active" as const }];
    const period = storagePeriodOptions({
      now: nov25,
      orders,
      monthPriceCents,
    });
    expect(
      storagePayCallToAction({
        enabled: true,
        choices: period.choices,
        skipDialog: period.skipDialog,
        orders,
      }),
    ).toEqual({ mode: "dialog", label: "Оплатить ноябрь" });
  });

  it("hides the button when storage is off or nothing is left to buy", () => {
    const period = storagePeriodOptions({
      now: nov25,
      orders: [],
      monthPriceCents,
    });
    expect(
      storagePayCallToAction({
        enabled: false,
        choices: period.choices,
        skipDialog: period.skipDialog,
        orders: [],
      }).mode,
    ).toBe("hidden");
    expect(
      storagePayCallToAction({
        enabled: true,
        choices: [],
        skipDialog: false,
        orders: [],
      }).mode,
    ).toBe("hidden");
  });
});

describe("historyRentalSuffix", () => {
  it("mentions a paid or refunded club bike only", () => {
    expect(historyRentalSuffix(null)).toBe("");
    expect(
      historyRentalSuffix({ status: "pending", amountCents: 60_000 }),
    ).toBe("");
    expect(
      historyRentalSuffix({ status: "cancelled", amountCents: 60_000 }),
    ).toBe("");
    expect(historyRentalSuffix({ status: "active", amountCents: 60_000 })).toBe(
      ` · велосипед клуба ${formatPriceRub(60_000)}`,
    );
    expect(
      historyRentalSuffix({ status: "refunded", amountCents: 60_000 }),
    ).toBe(" · велосипед клуба — возврат");
  });
});
