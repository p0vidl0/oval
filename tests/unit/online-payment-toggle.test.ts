import { afterEach, describe, expect, it } from "vitest";
import { isOnlinePaymentToggleDisabled } from "@/lib/config/online-payment-toggle";

describe("isOnlinePaymentToggleDisabled", () => {
  const prev = process.env.ONLINE_PAYMENT_TOGGLE_DISABLED;

  afterEach(() => {
    if (prev === undefined) {
      delete process.env.ONLINE_PAYMENT_TOGGLE_DISABLED;
    } else {
      process.env.ONLINE_PAYMENT_TOGGLE_DISABLED = prev;
    }
  });

  it("defaults to true when unset", () => {
    delete process.env.ONLINE_PAYMENT_TOGGLE_DISABLED;
    expect(isOnlinePaymentToggleDisabled()).toBe(true);
  });

  it("parses false", () => {
    process.env.ONLINE_PAYMENT_TOGGLE_DISABLED = "false";
    expect(isOnlinePaymentToggleDisabled()).toBe(false);
    process.env.ONLINE_PAYMENT_TOGGLE_DISABLED = '"false"';
    expect(isOnlinePaymentToggleDisabled()).toBe(false);
  });

  it("parses true", () => {
    process.env.ONLINE_PAYMENT_TOGGLE_DISABLED = "true";
    expect(isOnlinePaymentToggleDisabled()).toBe(true);
  });
});
