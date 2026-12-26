"use client";

import { useMemo, useState } from "react";
import { NlStatus } from "@/components/nl/status";
import { PaymentCheckoutPanel } from "@/components/payments/checkout-panel";
import { formatPriceRub } from "@/lib/format/datetime";
import type { TrainingCheckoutEquipmentView } from "@/lib/payments/training-equipment-checkout";

type Props = {
  registrationId: string;
  equipment: TrainingCheckoutEquipmentView;
  needsReceiptContact: boolean;
  initialChecking: boolean;
  paymentFailed: boolean;
  failureHint?: string;
  displayAmountCents: number;
  currency: string;
  initialWithEquipment: boolean;
  paymentStatusLabel?: string;
  /** В mock-режиме показываем только выбор варианта, без редиректа в банк. */
  bankCheckout: boolean;
};

export function TrainingPaymentCheckoutPanel({
  registrationId,
  equipment,
  needsReceiptContact,
  initialChecking,
  paymentFailed,
  failureHint,
  displayAmountCents,
  currency,
  initialWithEquipment,
  paymentStatusLabel,
  bankCheckout,
}: Props) {
  const [withEquipment, setWithEquipment] = useState(
    equipment.showChoice &&
      equipment.equipmentSelectable &&
      initialWithEquipment,
  );

  const amountCents = useMemo(() => {
    if (!equipment.showChoice || !withEquipment) {
      return equipment.trainingPriceCents;
    }
    return equipment.trainingPriceCents + equipment.equipmentPriceCents;
  }, [equipment, withEquipment]);

  const showAmount = equipment.showChoice ? amountCents : displayAmountCents;

  return (
    <>
      <dl
        className="nl-field"
        style={{ marginTop: "var(--space-6)", gap: "var(--space-3)" }}
      >
        <div>
          <dt className="nl-label">Сумма</dt>
          <dd
            className="nl-mono"
            style={{ fontSize: 20 }}
            data-testid="checkout-amount"
          >
            {formatPriceRub(showAmount, currency)}
          </dd>
        </div>
        <div>
          <dt className="nl-label">Статус</dt>
          <dd>
            {paymentFailed ? (
              <NlStatus variant="due">
                {paymentStatusLabel ?? "Не прошёл"}
              </NlStatus>
            ) : (
              <NlStatus variant="due">
                Ждёт оплаты · {formatPriceRub(showAmount, currency)}
              </NlStatus>
            )}
          </dd>
        </div>
      </dl>

      {equipment.showChoice ? (
        <fieldset
          className="nl-field"
          style={{ marginTop: "var(--space-6)", gap: "var(--space-3)" }}
          data-testid="checkout-equipment-choice"
        >
          <legend className="nl-label">Вариант оплаты</legend>
          <label className="nl-choice-row">
            <input
              type="radio"
              name="checkout_equipment"
              checked={!withEquipment}
              onChange={() => setWithEquipment(false)}
            />
            <span>
              Обычная тренировка ·{" "}
              {formatPriceRub(equipment.trainingPriceCents, currency)}
            </span>
          </label>
          <label
            className="nl-choice-row"
            style={
              !equipment.equipmentSelectable
                ? { opacity: 0.55, cursor: "not-allowed" }
                : undefined
            }
          >
            <input
              type="radio"
              name="checkout_equipment"
              checked={withEquipment}
              disabled={!equipment.equipmentSelectable}
              onChange={() => setWithEquipment(true)}
            />
            <span>
              Тренировка с инвентарём ·{" "}
              {formatPriceRub(
                equipment.trainingPriceCents + equipment.equipmentPriceCents,
                currency,
              )}
            </span>
          </label>
          {equipment.equipmentUnavailableReason ? (
            <p className="caption" style={{ margin: 0, color: "var(--ink-2)" }}>
              {equipment.equipmentUnavailableReason}
            </p>
          ) : null}
        </fieldset>
      ) : null}

      {bankCheckout ? (
        <PaymentCheckoutPanel
          subject={{ kind: "training", registrationId }}
          needsReceiptContact={needsReceiptContact}
          initialChecking={initialChecking}
          paymentFailed={paymentFailed}
          failureHint={failureHint}
          withEquipment={equipment.showChoice && withEquipment}
        />
      ) : null}
    </>
  );
}
