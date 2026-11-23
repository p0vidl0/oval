import { describe, expect, it } from "vitest";
import { tbankFailureHint } from "@/lib/payments/tbank/failure-hint";

describe("tbankFailureHint", () => {
  it("maps terminal bank statuses", () => {
    expect(tbankFailureHint({ tbankStatus: "REJECTED" })).toMatch(
      /Банк не принял/,
    );
    expect(tbankFailureHint({ tbankStatus: "CANCELED" })).toMatch(/отменена/i);
  });

  it("falls back when status unknown", () => {
    expect(tbankFailureHint({})).toMatch(/не завершена/i);
  });
});
