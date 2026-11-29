import { afterEach, describe, expect, it } from "vitest";
import {
  readBikeRentalPriceCents,
  readBikeStoragePriceCents,
} from "@/lib/config/bike-services";

describe("bike service prices", () => {
  const prevStorage = process.env.BIKE_STORAGE_PRICE_RUB;
  const prevRental = process.env.BIKE_RENTAL_PRICE_RUB;

  afterEach(() => {
    restore("BIKE_STORAGE_PRICE_RUB", prevStorage);
    restore("BIKE_RENTAL_PRICE_RUB", prevRental);
  });

  it("falls back to 2000 ₽ and 600 ₽ when unset, empty, or invalid", () => {
    delete process.env.BIKE_STORAGE_PRICE_RUB;
    delete process.env.BIKE_RENTAL_PRICE_RUB;
    expect(readBikeStoragePriceCents()).toBe(200_000);
    expect(readBikeRentalPriceCents()).toBe(60_000);

    for (const raw of ["", "   ", "abc", "0", "-1", "0.4"]) {
      process.env.BIKE_STORAGE_PRICE_RUB = raw;
      process.env.BIKE_RENTAL_PRICE_RUB = raw;
      expect(readBikeStoragePriceCents()).toBe(200_000);
      expect(readBikeRentalPriceCents()).toBe(60_000);
    }
  });

  it("reads whole rubles into cents", () => {
    process.env.BIKE_STORAGE_PRICE_RUB = "1500";
    process.env.BIKE_RENTAL_PRICE_RUB = " 750 ";
    expect(readBikeStoragePriceCents()).toBe(150_000);
    expect(readBikeRentalPriceCents()).toBe(75_000);
  });

  it("floors a fractional ruble", () => {
    process.env.BIKE_STORAGE_PRICE_RUB = "2000.9";
    expect(readBikeStoragePriceCents()).toBe(200_000);
  });
});

function restore(name: string, prev: string | undefined) {
  if (prev === undefined) delete process.env[name];
  else process.env[name] = prev;
}
