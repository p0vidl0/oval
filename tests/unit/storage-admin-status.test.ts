import { describe, expect, it } from "vitest";
import {
  storageAdminRefundCaption,
  storageAdminStatusLabel,
} from "@/lib/domain/service-order/admin-storage-status";
import { formatPriceRub } from "@/lib/format/datetime";

const base = {
  amountCents: 200_000,
  currency: "RUB",
  refundedAmountCents: 0,
  refundedAt: null,
} as const;

describe("storage admin status", () => {
  it("keeps the open label when there is no refund", () => {
    expect(
      storageAdminStatusLabel("Оплачено · ноябрь", {
        ...base,
        status: "active",
      }),
    ).toBe("Оплачено · ноябрь");
  });

  it("shows full refund with amount", () => {
    expect(
      storageAdminStatusLabel("Возврат", {
        ...base,
        status: "refunded",
        refundedAmountCents: 200_000,
      }),
    ).toBe(`Возврат · ${formatPriceRub(200_000)}`);
  });

  it("shows partial refund caption with date", () => {
    expect(
      storageAdminRefundCaption({
        ...base,
        status: "active",
        refundedAmountCents: 186_700,
        refundedAt: new Date("2026-11-29T18:03:28.174Z"),
      }),
    ).toBe(`Возврат ${formatPriceRub(186_700)} · 30 ноя`);
  });
});
