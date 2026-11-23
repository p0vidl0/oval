export type PaymentProviderId = "mock" | "tbank" | string;

export function getPaymentProviderId(): PaymentProviderId {
  return process.env.PAYMENT_PROVIDER?.trim() || "mock";
}

export function isTbankPaymentProvider(): boolean {
  return getPaymentProviderId() === "tbank";
}

export function getPaymentWebhookSecret(): string | undefined {
  const s = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
  return s || undefined;
}
