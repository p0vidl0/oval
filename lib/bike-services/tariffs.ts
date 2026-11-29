import { eq } from "drizzle-orm";
import {
  readBikeRentalPriceCents,
  readBikeStoragePriceCents,
} from "@/lib/config/bike-services";
import { db } from "@/lib/db/client";
import { serviceTariffs } from "@/lib/db/schema";

export type ServiceKind = "storage" | "rental";

export type ServiceTariffView = {
  kind: ServiceKind;
  enabled: boolean;
  /** Только аренда. `null` — без лимита. */
  rentalCapacity: number | null;
  priceCents: number;
};

export async function listServiceTariffs(): Promise<{
  storage: ServiceTariffView;
  rental: ServiceTariffView;
}> {
  const rows = await db.select().from(serviceTariffs);
  return {
    storage: present(rows, "storage", readBikeStoragePriceCents()),
    rental: present(rows, "rental", readBikeRentalPriceCents()),
  };
}

export async function updateServiceTariff(params: {
  kind: ServiceKind;
  enabled: boolean;
  rentalCapacity?: number | null;
  actorUserId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  if (params.kind === "rental" && params.rentalCapacity !== undefined) {
    const capacity = params.rentalCapacity;
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0)) {
      return { ok: false, error: "Некорректный лимит мест" };
    }
  }

  const patch: {
    enabled: boolean;
    updatedAt: Date;
    updatedBy: string;
    rentalCapacity?: number | null;
  } = {
    enabled: params.enabled,
    updatedAt: new Date(),
    updatedBy: params.actorUserId,
  };
  if (params.kind === "rental" && params.rentalCapacity !== undefined) {
    patch.rentalCapacity = params.rentalCapacity;
  }

  const updated = await db
    .update(serviceTariffs)
    .set(patch)
    .where(eq(serviceTariffs.kind, params.kind))
    .returning({ kind: serviceTariffs.kind });
  if (!updated[0]) {
    return { ok: false, error: "Тариф не найден" };
  }
  return { ok: true };
}

function present(
  rows: {
    kind: ServiceKind;
    enabled: boolean;
    rentalCapacity: number | null;
  }[],
  kind: ServiceKind,
  priceCents: number,
): ServiceTariffView {
  const row = rows.find((item) => item.kind === kind);
  return {
    kind,
    enabled: row?.enabled ?? false,
    rentalCapacity: kind === "rental" ? (row?.rentalCapacity ?? null) : null,
    priceCents,
  };
}
