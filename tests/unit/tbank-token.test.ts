import { describe, expect, it } from "vitest";
import {
  formatTbankOrderId,
  nextTbankAttempt,
  parseTbankOrderId,
} from "@/lib/payments/tbank/order-id";
import {
  buildTbankToken,
  signTbankRequest,
  tokenPayloadFromRoot,
  verifyTbankToken,
} from "@/lib/payments/tbank/token";

describe("tbank token", () => {
  it("signs root scalars only", () => {
    const body = {
      TerminalKey: "T1",
      Amount: 50000,
      OrderId: "ord-1",
      Receipt: { Items: [] },
      Success: true,
    };
    const token = signTbankRequest(body, "secret");
    expect(token).toHaveLength(64);
    expect(verifyTbankToken({ ...body, Token: token }, "secret")).toBe(true);
  });

  it("uses true/false for booleans in notifications", () => {
    const params = tokenPayloadFromRoot({ Success: true, TerminalKey: "K" });
    expect(params.Success).toBe("true");
    const token = buildTbankToken(params, "pwd");
    expect(token).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("tbank order id", () => {
  const paymentId = "550e8400-e29b-41d4-a716-446655440000";

  it("parses attempt suffix", () => {
    expect(parseTbankOrderId(`${paymentId}-3`)).toEqual({
      paymentId,
      attempt: 3,
    });
  });

  it("formats within 50 chars", () => {
    expect(formatTbankOrderId(paymentId, 12).length).toBeLessThanOrEqual(50);
  });

  it("increments attempt across resets", () => {
    const attempt = nextTbankAttempt({
      tbankAttempt: 2,
      previous: [{ tbankAttempt: 5 }],
    });
    expect(attempt).toBe(6);
  });
});
