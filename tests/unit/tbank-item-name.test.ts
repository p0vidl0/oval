import { describe, expect, it } from "vitest";
import { formatTbankTrainingItemName } from "@/lib/payments/tbank/item-name";

describe("formatTbankTrainingItemName", () => {
  it("prefixes title with dd.mm in club timezone", () => {
    const startsAt = new Date("2026-06-15T14:00:00.000Z");
    expect(formatTbankTrainingItemName("Техничная", startsAt)).toBe(
      "15.06 Техничная",
    );
  });
});
