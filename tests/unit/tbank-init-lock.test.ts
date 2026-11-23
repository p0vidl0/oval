import { describe, expect, it } from "vitest";
import {
  isTbankInitInFlight,
  TBANK_INIT_LOCK_MS,
} from "@/lib/payments/tbank/init-lock";

describe("isTbankInitInFlight", () => {
  const now = Date.parse("2026-01-01T12:00:00.000Z");

  it("is false without timestamp", () => {
    expect(isTbankInitInFlight({}, now)).toBe(false);
  });

  it("is true inside the window", () => {
    const at = new Date(now - TBANK_INIT_LOCK_MS + 1000).toISOString();
    expect(isTbankInitInFlight({ tbankInitInFlightAt: at }, now)).toBe(true);
  });

  it("is false after the window", () => {
    const at = new Date(now - TBANK_INIT_LOCK_MS - 1).toISOString();
    expect(isTbankInitInFlight({ tbankInitInFlightAt: at }, now)).toBe(false);
  });
});
