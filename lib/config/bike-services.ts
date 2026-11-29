function readIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/** Целые рубли из env → копейки. Пусто, не число или ≤ 0 — fallback. */
function readPriceCents(name: string, fallbackRub: number): number {
  const rub = readIntEnv(name, fallbackRub);
  return (rub > 0 ? rub : fallbackRub) * 100;
}

/** Полный месяц хранения. `BIKE_STORAGE_PRICE_RUB`, по умолчанию 2 000 ₽. */
export function readBikeStoragePriceCents(): number {
  return readPriceCents("BIKE_STORAGE_PRICE_RUB", 2000);
}

/** Аренда велосипеда клуба на одну тренировку. `BIKE_RENTAL_PRICE_RUB`, по умолчанию 600 ₽. */
export function readBikeRentalPriceCents(): number {
  return readPriceCents("BIKE_RENTAL_PRICE_RUB", 600);
}
