import { describe, expect, it } from "vitest";
import { isOpenServiceOrderForMerge } from "@/lib/bike-services/payability";

describe("isOpenServiceOrderForMerge", () => {
  const novEnd = new Date("2026-11-19T17:59:59.000Z");
  const nov21 = new Date("2026-11-21T10:00:00+06:00");

  it("ignores lapsed pending storage", () => {
    expect(
      isOpenServiceOrderForMerge(
        {
          kind: "storage",
          status: "pending",
          periodMonth: "2026-11",
          periodEndsAt: novEnd,
          trainingSessionId: null,
        } as never,
        nov21,
      ),
    ).toBe(false);
    expect(
      isOpenServiceOrderForMerge(
        {
          kind: "storage",
          status: "active",
          periodMonth: "2026-11",
          periodEndsAt: novEnd,
          trainingSessionId: null,
        } as never,
        nov21,
      ),
    ).toBe(true);
  });
});
