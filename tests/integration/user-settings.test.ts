import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createRentalOrder } from "@/lib/bike-services/service";
import { updateServiceTariff } from "@/lib/bike-services/tariffs";
import { db } from "@/lib/db/client";
import { userSettings } from "@/lib/db/schema";
import { loadRentalSnapshots } from "@/lib/feed/feed-rental";
import {
  getUserSettings,
  isBikeRentalOfferEnabled,
  setBikeRentalOfferEnabled,
} from "@/lib/user-settings/queries";
import {
  seedPublishedAnnouncement,
  seedRegistration,
  seedUser,
} from "./helpers/seed";
import { useIntegrationDb } from "./helpers/setup";

const run = process.env.OVAL_INTEGRATION === "1" ? describe : describe.skip;

const nov18 = new Date("2026-11-18T10:00:00+06:00");

run("user settings — bike rental offer", () => {
  useIntegrationDb();

  it("defaults to enabled without a row", async () => {
    const userId = await seedUser();
    expect(await isBikeRentalOfferEnabled(userId)).toBe(true);
    expect(await getUserSettings(userId)).toMatchObject({
      bikeRentalOfferEnabled: true,
    });
  });

  it("blocks self-service rental when disabled and allows again when enabled", async () => {
    const actorUserId = await seedUser("tariff-admin-rental-offer");
    const tariff = await updateServiceTariff({
      kind: "rental",
      enabled: true,
      actorUserId,
    });
    expect(tariff.ok).toBe(true);
    const userId = await seedUser("rental-offer");
    const { sessionId } = await seedPublishedAnnouncement();
    await seedRegistration(userId, sessionId);

    await setBikeRentalOfferEnabled(userId, false);
    expect(await isBikeRentalOfferEnabled(userId)).toBe(false);
    expect(
      await createRentalOrder({ userId, sessionId, now: nov18 }),
    ).toMatchObject({
      ok: false,
      error: "Вы отключили предложение аренды",
    });

    await setBikeRentalOfferEnabled(userId, true);
    expect(
      await createRentalOrder({ userId, sessionId, now: nov18 }),
    ).toMatchObject({ ok: true });

    const [row] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId));
    expect(row?.bikeRentalOfferEnabled).toBe(true);
  });

  it("hides feed rental snapshots when disabled but keeps a pending order", async () => {
    const actorUserId = await seedUser("tariff-admin-rental-feed");
    expect(
      await updateServiceTariff({
        kind: "rental",
        enabled: true,
        actorUserId,
      }),
    ).toMatchObject({ ok: true });

    const userId = await seedUser("rental-feed-offer");
    const { sessionId } = await seedPublishedAnnouncement();
    await seedRegistration(userId, sessionId);

    const on = await loadRentalSnapshots(userId, [sessionId]);
    expect(on.get(sessionId)).toMatchObject({ enabled: true, order: null });

    await setBikeRentalOfferEnabled(userId, false);
    const off = await loadRentalSnapshots(userId, [sessionId]);
    expect(off.get(sessionId)).toBeNull();

    await setBikeRentalOfferEnabled(userId, true);
    const order = await createRentalOrder({ userId, sessionId, now: nov18 });
    expect(order).toMatchObject({ ok: true });
    if (!order.ok) return;

    await setBikeRentalOfferEnabled(userId, false);
    const withPending = await loadRentalSnapshots(userId, [sessionId]);
    expect(withPending.get(sessionId)).toMatchObject({
      enabled: false,
      order: { id: order.orderId, status: "pending" },
    });
  });
});
