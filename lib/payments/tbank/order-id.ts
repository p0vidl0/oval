/** Парсит OrderId вида `<uuid>-<attempt>`. */
export function parseTbankOrderId(orderId: string): {
  paymentId: string;
  attempt?: number;
} {
  const lastDash = orderId.lastIndexOf("-");
  if (lastDash <= 0) return { paymentId: orderId };
  const suffix = orderId.slice(lastDash + 1);
  if (/^\d+$/.test(suffix)) {
    return { paymentId: orderId.slice(0, lastDash), attempt: Number(suffix) };
  }
  return { paymentId: orderId };
}

export function formatTbankOrderId(paymentId: string, attempt: number): string {
  const id = `${paymentId}-${attempt}`;
  if (id.length > 50) {
    throw new Error("OrderId слишком длинный для Т-Банка");
  }
  return id;
}

export function nextTbankAttempt(
  metadata: Record<string, unknown> | null | undefined,
): number {
  let max = 0;
  if (metadata && typeof metadata.tbankAttempt === "number") {
    max = metadata.tbankAttempt;
  }
  const previous = metadata?.previous;
  if (Array.isArray(previous)) {
    for (const entry of previous) {
      if (entry && typeof entry === "object") {
        const att = (entry as { tbankAttempt?: number }).tbankAttempt;
        if (typeof att === "number") max = Math.max(max, att);
      }
    }
  }
  return max + 1;
}
