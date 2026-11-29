import { describe, expect, it } from "vitest";
import { storageFeedReminder } from "@/lib/domain/service-order/copy";

const nov24 = new Date("2026-11-24T04:00:00Z");
const nov25 = new Date("2026-11-25T04:00:00Z");
const dec1 = new Date("2026-12-01T04:00:00Z");

describe("storageFeedReminder", () => {
  it("asks to pay the next month from the 25th", () => {
    expect(
      storageFeedReminder({
        now: nov25,
        orders: [{ periodMonth: "2026-11", status: "active" }],
      }),
    ).toEqual({
      text: "Хранение до 30 ноября. Оплатить декабрь →",
      href: "/cabinet#bike",
    });
  });

  it("stays quiet before the 25th when the current month is paid", () => {
    expect(
      storageFeedReminder({
        now: nov24,
        orders: [{ periodMonth: "2026-11", status: "active" }],
      }),
    ).toBeNull();
  });

  it("does not offer the next month when it is already open", () => {
    expect(
      storageFeedReminder({
        now: nov25,
        orders: [
          { periodMonth: "2026-11", status: "active" },
          { periodMonth: "2026-12", status: "pending" },
        ],
      }),
    ).toBeNull();
  });

  it("reminds that the new month is unpaid when the previous one was", () => {
    expect(
      storageFeedReminder({
        now: dec1,
        orders: [{ periodMonth: "2026-11", status: "active" }],
      }),
    ).toEqual({
      text: "Хранение за декабрь не оплачено →",
      href: "/cabinet#bike",
    });
    expect(
      storageFeedReminder({
        now: nov25,
        orders: [{ periodMonth: "2026-10", status: "active" }],
      }),
    ).toEqual({
      text: "Хранение за ноябрь не оплачено →",
      href: "/cabinet#bike",
    });
  });

  it("treats a pending current month as not paid", () => {
    expect(
      storageFeedReminder({
        now: dec1,
        orders: [
          { periodMonth: "2026-11", status: "active" },
          { periodMonth: "2026-12", status: "pending" },
        ],
      })?.text,
    ).toBe("Хранение за декабрь не оплачено →");
  });

  it("does not treat shortened storage as paid for the next-month banner", () => {
    expect(
      storageFeedReminder({
        now: nov25,
        orders: [
          {
            periodMonth: "2026-11",
            status: "active",
            periodEndsAt: new Date("2026-11-24T17:59:59.000Z"),
          },
        ],
      }),
    ).toBeNull();
  });

  it("says nothing without a paid month", () => {
    expect(storageFeedReminder({ now: dec1, orders: [] })).toBeNull();
    expect(
      storageFeedReminder({
        now: dec1,
        orders: [{ periodMonth: "2026-12", status: "active" }],
      }),
    ).toBeNull();
  });
});
