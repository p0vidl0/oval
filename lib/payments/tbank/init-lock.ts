/** Пока Init в процессе, второй запрос не должен слать новый OrderId. */
export const TBANK_INIT_LOCK_MS = 90_000;

export const TBANK_INIT_BUSY_MESSAGE =
  "Оплата уже создаётся. Подождите несколько секунд и нажмите «Оплатить» снова.";

export function isTbankInitInFlight(
  metadata: Record<string, unknown> | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const raw = metadata?.tbankInitInFlightAt;
  if (typeof raw !== "string") return false;
  const t = Date.parse(raw);
  if (Number.isNaN(t)) return false;
  return nowMs - t < TBANK_INIT_LOCK_MS;
}

export function clearTbankInitInFlight(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...metadata };
  delete next.tbankInitInFlightAt;
  return next;
}
