import { describe, expect, it } from "vitest";
import {
  isStaleTbankProviderPayment,
  readStaleTbankPaymentIds,
  rememberStaleTbankPaymentId,
} from "@/lib/payments/tbank/stale-checkout";

describe("stale tbank checkout metadata", () => {
  it("remembers previous provider payment ids once", () => {
    const first = rememberStaleTbankPaymentId({}, "12345");
    const second = rememberStaleTbankPaymentId(first, "12345");
    expect(readStaleTbankPaymentIds(second)).toEqual(["12345"]);
  });

  it("treats a replaced external id as stale", () => {
    expect(
      isStaleTbankProviderPayment({ externalId: "999", metadata: {} }, "111"),
    ).toBe(true);
    expect(
      isStaleTbankProviderPayment({ externalId: "999", metadata: {} }, "999"),
    ).toBe(false);
  });
});
