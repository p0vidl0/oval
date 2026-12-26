import { describe, expect, it } from "vitest";
import { storagePeriodBounds } from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";
import { cabinetPaymentRow } from "@/lib/payments/cabinet-row";

const nov27 = new Date("2026-11-27T04:00:00Z");

describe("cabinetPaymentRow", () => {
  it("lists a training, a rental and storage with a partial refund", () => {
    const training = cabinetPaymentRow({
      kind: "training",
      startsAt: nov27,
      title: "Ночная",
      status: "succeeded",
      amountCents: 100_000,
      currency: "RUB",
      refundedAmountCents: 0,
      metadata: { withEquipment: true },
    });
    expect(training).toMatchObject({
      leading: "27 ноя",
      title: `Ночная · с инвентарём · ${formatPriceRub(100_000)}`,
      status: "оплачено",
      paid: true,
      variant: "default",
    });

    const rental = cabinetPaymentRow({
      kind: "rental",
      startsAt: nov27,
      status: "succeeded",
      amountCents: 60_000,
      currency: "RUB",
      refundedAmountCents: 0,
    });
    expect(rental).toMatchObject({
      leading: "27 ноя",
      title: `Аренда велосипеда · ${formatPriceRub(60_000)}`,
      status: "оплачено",
    });

    const from18 = storagePeriodBounds("2026-11", 18);
    const storage = cabinetPaymentRow({
      kind: "storage",
      periodMonth: "2026-11",
      periodStartsAt: from18.startsAt,
      status: "succeeded",
      amountCents: 86_700,
      currency: "RUB",
      refundedAmountCents: 40_000,
    });
    expect(storage).toMatchObject({
      leading: "Ноябрь с 18-го",
      title: `Хранение · ${formatPriceRub(86_700)}`,
      status: `частичный возврат ${formatPriceRub(40_000)}`,
      paid: false,
    });

    const december = cabinetPaymentRow({
      kind: "storage",
      periodMonth: "2026-12",
      periodStartsAt: storagePeriodBounds("2026-12", 1).startsAt,
      status: "succeeded",
      amountCents: 200_000,
      currency: "RUB",
      refundedAmountCents: 0,
    });
    expect(december.leading).toBe("Декабрь");
    expect(december.status).toBe("оплачено");
  });

  it("calls a full refund a return", () => {
    const row = cabinetPaymentRow({
      kind: "training",
      startsAt: nov27,
      title: "Ночная",
      status: "cancelled",
      amountCents: 100_000,
      currency: "RUB",
      refundedAmountCents: 100_000,
      metadata: { refundedAt: "2026-11-27T12:00:00Z" },
    });
    expect(row.status).toBe("возврат");
    expect(row.variant).toBe("cancelled");
  });
});
