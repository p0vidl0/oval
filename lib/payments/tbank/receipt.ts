import {
  getTbankMeasurementUnit,
  getTbankPaymentMethod,
  getTbankPaymentObject,
  getTbankTaxation,
  getTbankVat,
} from "@/lib/payments/tbank/config";

export type ReceiptContact = { email?: string; phone?: string };

export function buildTbankReceipt(params: {
  itemName: string;
  amountCents: number;
  contact: ReceiptContact;
}): Record<string, unknown> {
  const name =
    params.itemName.length > 128
      ? `${params.itemName.slice(0, 125)}…`
      : params.itemName;
  const receipt: Record<string, unknown> = {
    Taxation: getTbankTaxation(),
    Items: [
      {
        Name: name,
        Price: params.amountCents,
        Quantity: 1,
        Amount: params.amountCents,
        Tax: getTbankVat(),
        PaymentMethod: getTbankPaymentMethod(),
        PaymentObject: getTbankPaymentObject(),
        MeasurementUnit: getTbankMeasurementUnit(),
      },
    ],
  };
  if (params.contact.email?.trim()) {
    receipt.Email = params.contact.email.trim();
  }
  if (params.contact.phone?.trim()) {
    receipt.Phone = params.contact.phone.trim().replace(/\D/g, "");
  }
  return receipt;
}
