import { describe, expect, it } from "vitest";
import {
  type DescribeServiceOrderInput,
  describeServiceOrder,
} from "@/lib/domain/service-order/describe";
import { storagePeriodBounds } from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";

const now = new Date("2026-11-18T04:00:00Z");
const november = storagePeriodBounds("2026-11", 1);
const from18 = storagePeriodBounds("2026-11", 18);

function view(
  overrides: Partial<DescribeServiceOrderInput["order"]> & {
    viewer?: DescribeServiceOrderInput["viewer"];
    sessionStatus?: "scheduled" | "cancelled";
    now?: Date;
  } = {},
) {
  const { viewer, sessionStatus, now: at, ...order } = overrides;
  return describeServiceOrder({
    order: {
      kind: "storage",
      status: "pending",
      amountCents: 200_000,
      periodMonth: "2026-11",
      periodEndsAt: november.endsAt,
      refundedAmountCents: 0,
      cancelledBy: null,
      ...order,
    },
    session: sessionStatus ? { status: sessionStatus } : null,
    viewer: viewer ?? "participant",
    now: at ?? now,
  });
}

describe("describeServiceOrder", () => {
  it("labels an open storage order for both viewers", () => {
    const price = formatPriceRub(200_000);
    expect(view().label).toBe(`Ноябрь ждёт оплаты · ${price}`);
    expect(view({ status: "active" }).label).toBe("Оплачено · ноябрь");
    expect(view({ status: "active", viewer: "staff" }).label).toBe(
      "Оплачено · ноябрь",
    );
    expect(
      view({
        status: "active",
        periodEndsAt: new Date("2026-11-24T23:59:59+06:00"),
      }).label,
    ).toBe("Оплачено · ноябрь до 24-го");
    expect(
      view({ status: "active", ...periodFields(from18), amountCents: 86_700 })
        .label,
    ).toBe("Оплачено · ноябрь");
  });

  it("labels rental and closed orders", () => {
    expect(
      view({ kind: "rental", periodMonth: null, periodEndsAt: null }).label,
    ).toBe("Ждёт оплаты");
    expect(
      view({
        kind: "rental",
        status: "active",
        periodMonth: null,
        periodEndsAt: null,
      }).label,
    ).toBe("Велосипед клуба оплачен");
    expect(view({ status: "cancelled", cancelledBy: "user" }).label).toBe(
      "Отменён вами",
    );
    expect(
      view({ status: "cancelled", cancelledBy: "user", viewer: "staff" }).label,
    ).toBe("Отменил участник");
    expect(view({ status: "cancelled", cancelledBy: "admin" }).label).toBe(
      "Отменён клубом",
    );
    expect(
      view({ status: "cancelled", cancelledBy: "session_cancelled" }).label,
    ).toBe("Тренировка отменена");
    expect(
      view({ status: "cancelled", cancelledBy: "registration_cancelled" })
        .label,
    ).toBe("Запись отменена");
    expect(view({ status: "refunded" }).label).toBe("Возврат оформлен");
    expect(view({ status: "refunded", viewer: "staff" }).label).toBe("Возврат");
  });

  it("treats an unpaid storage order as closed after the period", () => {
    const lapsed = view({
      now: new Date("2026-12-01T00:00:00+06:00"),
    });
    expect(lapsed.label).toBe("Не оплачен");
    expect(lapsed.variant).toBe("cancelled");
    expect(lapsed.actions).toEqual({
      payOnline: false,
      cancel: false,
      markPaid: false,
      refund: false,
    });
  });

  it("gives pay and cancel to the participant, mark-paid and refund to staff", () => {
    expect(view().actions).toEqual({
      payOnline: true,
      cancel: true,
      markPaid: false,
      refund: false,
    });
    expect(view({ viewer: "staff" }).actions).toEqual({
      payOnline: false,
      cancel: true,
      markPaid: true,
      refund: false,
    });
    expect(view({ status: "active", viewer: "staff" }).actions.refund).toBe(
      true,
    );
    expect(
      view({ status: "active", viewer: "staff", refundedAmountCents: 40_000 })
        .actions.refund,
    ).toBe(false);
    expect(view({ status: "active" }).actions).toEqual({
      payOnline: false,
      cancel: false,
      markPaid: false,
      refund: false,
    });
    expect(
      view({
        kind: "rental",
        sessionStatus: "cancelled",
        periodMonth: null,
        periodEndsAt: null,
      }).actions.payOnline,
    ).toBe(false);
  });
});

function periodFields(bounds: { startsAt: Date; endsAt: Date }) {
  return { periodEndsAt: bounds.endsAt };
}
