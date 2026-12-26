import type { PaymentPurpose } from "@/lib/payments/purpose";

export type TrainingPaymentEquipmentMeta = {
  withEquipment: boolean;
  equipmentCents: number;
  equipmentOrderId: string | null;
  /** Для переиспользования сессии Т-Банка при том же варианте оплаты. */
  tbankCheckoutSignature?: string;
};

export function readTrainingEquipmentMeta(
  metadata: Record<string, unknown> | null | undefined,
): TrainingPaymentEquipmentMeta {
  return {
    withEquipment: metadata?.withEquipment === true,
    equipmentCents:
      typeof metadata?.equipmentCents === "number"
        ? metadata.equipmentCents
        : 0,
    equipmentOrderId:
      typeof metadata?.equipmentOrderId === "string"
        ? metadata.equipmentOrderId
        : null,
    tbankCheckoutSignature:
      typeof metadata?.tbankCheckoutSignature === "string"
        ? metadata.tbankCheckoutSignature
        : undefined,
  };
}

export function trainingCheckoutSignature(input: {
  amountCents: number;
  purpose: PaymentPurpose;
}): string {
  return `${input.amountCents}:${input.purpose.receiptItemName}`;
}

export function mergeTrainingEquipmentMeta(
  base: Record<string, unknown> | null | undefined,
  patch: Partial<TrainingPaymentEquipmentMeta>,
): Record<string, unknown> {
  const next = { ...(base ?? {}) };
  if (patch.withEquipment !== undefined) {
    if (patch.withEquipment) next.withEquipment = true;
    else delete next.withEquipment;
  }
  if (patch.equipmentCents !== undefined) {
    if (patch.equipmentCents > 0) next.equipmentCents = patch.equipmentCents;
    else delete next.equipmentCents;
  }
  if (patch.equipmentOrderId !== undefined) {
    if (patch.equipmentOrderId) next.equipmentOrderId = patch.equipmentOrderId;
    else delete next.equipmentOrderId;
  }
  if (patch.tbankCheckoutSignature !== undefined) {
    if (patch.tbankCheckoutSignature) {
      next.tbankCheckoutSignature = patch.tbankCheckoutSignature;
    } else {
      delete next.tbankCheckoutSignature;
    }
  }
  return next;
}

/** Сброс незавершённой сессии Т-Банка при смене суммы или варианта. */
export function clearTbankReuseFields(
  meta: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...meta };
  delete next.tbankPaymentUrl;
  delete next.tbankCheckoutSignature;
  return next;
}
