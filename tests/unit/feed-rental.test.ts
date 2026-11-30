import { describe, expect, it } from "vitest";
import type { UserSessionRental } from "@/lib/bike-services/queries";
import { presentFeedRental } from "@/lib/feed/feed-rental";

const tariff = { enabled: true, priceCents: 60_000, capacity: 8 };

function state(
  status: "pending" | "active" | "refunded" | null,
): UserSessionRental {
  return {
    taken: 3,
    order: status
      ? ({
          id: "order-1",
          status,
          amountCents: 60_000,
          refundedAmountCents: 0,
          cancelledBy: null,
        } as UserSessionRental["order"])
      : null,
  };
}

describe("presentFeedRental", () => {
  it("keeps the offer when rental is on, even without an order", () => {
    expect(presentFeedRental(tariff, state(null))).toMatchObject({
      enabled: true,
      priceCents: 60_000,
      capacity: 8,
      taken: 3,
      order: null,
    });
  });

  it("hides the offer when the user turned off rental suggestions", () => {
    expect(presentFeedRental(tariff, state(null), false)).toBeNull();
  });

  it("hides the offer when rental is off and there is nothing to pay", () => {
    expect(
      presentFeedRental({ ...tariff, enabled: false }, state(null)),
    ).toBeNull();
    expect(
      presentFeedRental({ ...tariff, enabled: false }, state("refunded")),
    ).toBeNull();
  });

  it("keeps a pending order after the tariff is turned off", () => {
    expect(
      presentFeedRental({ ...tariff, enabled: false }, state("pending")),
    ).toMatchObject({
      enabled: false,
      order: { id: "order-1", status: "pending" },
    });
  });

  it("keeps a pending order when the user turned off rental suggestions", () => {
    expect(presentFeedRental(tariff, state("pending"), false)).toMatchObject({
      enabled: false,
      order: { id: "order-1", status: "pending" },
    });
  });
});
