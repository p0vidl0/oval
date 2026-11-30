import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { userSettings } from "@/lib/db/schema";

export type ResolvedUserSettings = {
  bikeRentalOfferEnabled: boolean;
};

const DEFAULTS: ResolvedUserSettings = {
  bikeRentalOfferEnabled: true,
};

export async function getUserSettings(
  userId: string,
): Promise<ResolvedUserSettings> {
  const rows = await db
    .select({ bikeRentalOfferEnabled: userSettings.bikeRentalOfferEnabled })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  const row = rows[0];
  if (!row) return DEFAULTS;
  return {
    bikeRentalOfferEnabled: row.bikeRentalOfferEnabled,
  };
}

export async function isBikeRentalOfferEnabled(
  userId: string,
): Promise<boolean> {
  const settings = await getUserSettings(userId);
  return settings.bikeRentalOfferEnabled;
}

export async function setBikeRentalOfferEnabled(
  userId: string,
  enabled: boolean,
): Promise<void> {
  const existing = await db
    .select({ userId: userSettings.userId })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  if (existing[0]) {
    await db
      .update(userSettings)
      .set({ bikeRentalOfferEnabled: enabled, updatedAt: new Date() })
      .where(eq(userSettings.userId, userId));
    return;
  }
  await db.insert(userSettings).values({
    userId,
    bikeRentalOfferEnabled: enabled,
  });
}
