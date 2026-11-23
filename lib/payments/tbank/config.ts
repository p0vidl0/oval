const TBANK_API_DEFAULT = "https://securepay.tinkoff.ru/v2";

export function getTbankTerminalKey(): string | undefined {
  const v = process.env.TBANK_TERMINAL_KEY?.trim();
  return v || undefined;
}

export function getTbankPassword(): string | undefined {
  const v = process.env.TBANK_PASSWORD?.trim();
  return v || undefined;
}

export function getTbankApiBaseUrl(): string {
  return (
    process.env.TBANK_API_BASE_URL?.trim().replace(/\/$/, "") ||
    TBANK_API_DEFAULT
  );
}

export function getTbankTaxation(): string {
  return process.env.TBANK_TAXATION?.trim() || "usn_income";
}

export function getTbankVat(): string {
  return process.env.TBANK_VAT?.trim() || "none";
}

export function getTbankPaymentMethod(): string {
  return process.env.TBANK_PAYMENT_METHOD?.trim() || "full_prepayment";
}

export function getTbankPaymentObject(): string {
  return process.env.TBANK_PAYMENT_OBJECT?.trim() || "service";
}

export function getTbankMeasurementUnit(): string {
  return process.env.TBANK_MEASUREMENT_UNIT?.trim() || "шт";
}

export function isTbankConfigured(): boolean {
  return Boolean(getTbankTerminalKey() && getTbankPassword());
}
