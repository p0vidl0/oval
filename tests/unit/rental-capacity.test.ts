import { describe, expect, it } from "vitest";
import {
  countHeldRentalSeats,
  RENTAL_HOLD_MS,
  rentalSeatHeld,
} from "@/lib/domain/service-order/rental-capacity";

const now = new Date("2026-11-18T10:00:00Z");

describe("rental capacity hold", () => {
  it("counts an active order and a pending order younger than 15 minutes", () => {
    const fresh = new Date(now.getTime() - RENTAL_HOLD_MS + 1);
    const expired = new Date(now.getTime() - RENTAL_HOLD_MS);
    expect(rentalSeatHeld({ status: "active", createdAt: expired }, now)).toBe(
      true,
    );
    expect(rentalSeatHeld({ status: "pending", createdAt: fresh }, now)).toBe(
      true,
    );
    expect(rentalSeatHeld({ status: "pending", createdAt: expired }, now)).toBe(
      false,
    );
    expect(rentalSeatHeld({ status: "cancelled", createdAt: fresh }, now)).toBe(
      false,
    );
    expect(rentalSeatHeld({ status: "refunded", createdAt: fresh }, now)).toBe(
      false,
    );
    expect(
      countHeldRentalSeats(
        [
          { status: "active", createdAt: expired },
          { status: "pending", createdAt: fresh },
          { status: "pending", createdAt: expired },
          { status: "cancelled", createdAt: fresh },
        ],
        now,
      ),
    ).toBe(2);
  });

  it("keeps a pending seat when it is held by a training payment", () => {
    const expired = new Date(now.getTime() - RENTAL_HOLD_MS - 1);
    const ctx = { paymentHeldOrderIds: new Set(["order-held"]) };
    expect(
      rentalSeatHeld(
        { id: "order-held", status: "pending", createdAt: expired },
        now,
        ctx,
      ),
    ).toBe(true);
    expect(
      rentalSeatHeld(
        { id: "other", status: "pending", createdAt: expired },
        now,
        ctx,
      ),
    ).toBe(false);
  });
});
