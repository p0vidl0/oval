/** PaymentId из ответа Т-Банка — числовая строка. */
export function isTbankProviderPaymentId(
  externalId: string | null | undefined,
): boolean {
  if (!externalId) return false;
  return /^\d{1,20}$/.test(externalId);
}

const REUSABLE_TBANK_STATUSES = new Set([
  "NEW",
  "FORM_SHOWED",
  "AUTHORIZING",
  "3DS_CHECKING",
  "3DS_CHECKED",
  "AUTHORIZED",
  "CONFIRMING",
  "PAY_CHECKING",
  "CONFIRM_CHECKING",
]);

export function isReusableTbankCheckout(
  metadata: Record<string, unknown> | null | undefined,
  paymentUrl: string | undefined,
): boolean {
  if (!paymentUrl) return false;
  const status = metadata?.tbankStatus;
  if (typeof status !== "string") return true;
  return REUSABLE_TBANK_STATUSES.has(status);
}

export const TBANK_TERMINAL_FAILURE = new Set([
  "REJECTED",
  "CANCELED",
  "DEADLINE_EXPIRED",
]);
