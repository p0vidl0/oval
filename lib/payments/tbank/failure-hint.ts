const HINTS: Record<string, string> = {
  REJECTED: "Банк не принял платёж — обычно это карта или лимит.",
  CANCELED: "Оплата отменена.",
  DEADLINE_EXPIRED: "Истекло время оплаты по ссылке.",
};

/** Короткая подсказка участнику по терминальному статусу Т-Банка. */
export function tbankFailureHint(
  metadata: Record<string, unknown> | null | undefined,
): string {
  const status = metadata?.tbankStatus;
  if (typeof status === "string" && HINTS[status]) {
    return HINTS[status];
  }
  return "Оплата не завершена. Деньги не списаны.";
}
