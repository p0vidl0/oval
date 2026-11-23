function parseEnvBoolean(
  raw: string | undefined,
  defaultValue: boolean,
): boolean {
  if (raw === undefined) return defaultValue;
  let v = raw.trim();
  if (!v) return defaultValue;
  if (
    (v.startsWith('"') && v.endsWith('"')) ||
    (v.startsWith("'") && v.endsWith("'"))
  ) {
    v = v.slice(1, -1).trim();
  }
  const lower = v.toLowerCase();
  if (["1", "true", "yes", "on"].includes(lower)) return true;
  if (["0", "false", "no", "off"].includes(lower)) return false;
  return defaultValue;
}

/**
 * Блокировать чекбокс «Принимать оплату онлайн» в админке.
 * `ONLINE_PAYMENT_TOGGLE_DISABLED` в `config.env` / `.env` (по умолчанию `true`).
 */
export function isOnlinePaymentToggleDisabled(): boolean {
  return parseEnvBoolean(process.env.ONLINE_PAYMENT_TOGGLE_DISABLED, true);
}
