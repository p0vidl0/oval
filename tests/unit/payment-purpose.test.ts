import { describe, expect, it } from "vitest";
import {
  paymentPurpose,
  serviceRefundReceiptItemName,
  storageRefundItemName,
} from "@/lib/payments/purpose";

describe("paymentPurpose", () => {
  const startsAt = new Date("2026-11-27T14:00:00.000Z");

  it("keeps the training receipt text and return path", () => {
    const purpose = paymentPurpose({
      kind: "training",
      registrationId: "reg-1",
      session: { id: "sess-1", title: "Ночная", startsAt },
    });
    expect(purpose.receiptItemName).toBe("27.11 Ночная");
    expect(purpose.description).toBe("Оплата тренировки: 27.11 Ночная");
    expect(purpose.returnPath).toBe("/cabinet/pay/reg-1");
    expect(purpose.adminHref).toBe("/admin/sessions/sess-1");
  });

  it("names a training with club equipment in one receipt line", () => {
    const purpose = paymentPurpose({
      kind: "training",
      registrationId: "reg-1",
      session: { id: "sess-1", title: "Ночная", startsAt },
      withEquipment: true,
    });
    expect(purpose.receiptItemName).toBe(
      "Тренировка с инвентарём 27.11 Ночная",
    );
    expect(purpose.description).toBe(
      "Оплата тренировки с инвентарём: 27.11 Ночная",
    );
    expect(serviceRefundReceiptItemName(purpose.receiptItemName)).toBe(
      "Возврат: Тренировка с инвентарём 27.11 Ночная",
    );
  });

  it("names storage by month and rental by the session", () => {
    expect(
      paymentPurpose({
        kind: "storage",
        orderId: "order-1",
        periodMonth: "2026-12",
      }),
    ).toMatchObject({
      title: "Хранение велосипеда, декабрь 2026",
      receiptItemName: "Хранение велосипеда, декабрь 2026",
      returnPath: "/cabinet/pay/service/order-1",
      adminHref: "/admin/bikes?month=2026-12",
    });
    expect(
      paymentPurpose({
        kind: "rental",
        orderId: "order-2",
        session: { id: "sess-1", title: "Ночная", startsAt },
      }).title,
    ).toBe("Аренда велосипеда 27.11 Ночная");
  });
});

describe("storageRefundItemName", () => {
  it("names the refunded days", () => {
    expect(
      storageRefundItemName(
        new Date("2026-11-25T00:00:00+06:00"),
        new Date("2026-11-30T23:59:59+06:00"),
      ),
    ).toBe("Возврат: хранение велосипеда, ноябрь 25–30");
  });
});
