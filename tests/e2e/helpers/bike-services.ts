import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  registrations,
  serviceOrders,
  serviceTariffs,
  trainingSessions,
} from "@/lib/db/schema";
import { user } from "@/lib/db/schema/auth-schema";
import {
  currentClubMonth,
  daysInMonth,
  nextMonthAvailable,
  shiftClubMonth,
  storagePeriodBounds,
} from "@/lib/domain/service-order/pricing";
import { insertFeedPost } from "@/tests/helpers/insert-feed-post";

export async function enableBikeTariffs() {
  await db
    .update(serviceTariffs)
    .set({ enabled: true })
    .where(eq(serviceTariffs.kind, "storage"));
  await db
    .update(serviceTariffs)
    .set({ enabled: true, rentalCapacity: 20 })
    .where(eq(serviceTariffs.kind, "rental"));
}

export async function insertBikeParticipant(suffix: string) {
  const id = `e2e-bike-${suffix}`;
  const name = `E2E Bike ${suffix}`;
  const email = `e2e-bike-${suffix}@oval.test`;
  await db.insert(user).values({
    id,
    name,
    email,
    emailVerified: true,
    role: "user",
  });
  return { id, name, email };
}

export async function insertBikeSuperAdmin(suffix: string) {
  const email = `e2e-bike-admin-${suffix}@oval.test`;
  await db.insert(user).values({
    id: `e2e-bike-admin-${suffix}`,
    name: `E2E Bike Admin ${suffix}`,
    email,
    emailVerified: true,
    role: "super_admin",
  });
  return email;
}

/** Запись на будущий анонс для аренды велосипеда в ленте. */
export async function seedRentalAnnouncement(suffix: string) {
  const title = `E2E Bike Rental ${suffix}`;
  const sessionId = `e2e-bike-sess-${suffix}`;
  const postId = `e2e-bike-post-${suffix}`;
  const startsAt = new Date(Date.now() + 7 * 86_400_000);
  await db.insert(trainingSessions).values({
    id: sessionId,
    title,
    startsAt,
    priceCents: 50_000,
    capacity: 20,
    status: "scheduled",
    onlinePaymentEnabled: true,
    registrationEnabled: true,
  });
  await insertFeedPost({
    id: postId,
    type: "training_announcement",
    title,
    body: "e2e bike rental",
    status: "published",
    publishedAt: new Date(),
    relatedSessionId: sessionId,
  });
  return { sessionId, title, postId };
}

export async function seedRegistrationForSession(
  userId: string,
  sessionId: string,
) {
  const registrationId = crypto.randomUUID();
  await db.insert(registrations).values({
    id: registrationId,
    userId,
    trainingSessionId: sessionId,
    status: "active",
    paymentState: "due",
  });
  return registrationId;
}

/** Активное хранение — для плашки над лентой. */
export async function seedStorageReminderState(userId: string) {
  const now = new Date();
  const current = currentClubMonth(now);
  const previous = shiftClubMonth(current, -1);
  if (nextMonthAvailable(now)) {
    const bounds = storagePeriodBounds(current, 1);
    await db.insert(serviceOrders).values({
      id: crypto.randomUUID(),
      userId,
      kind: "storage",
      status: "active",
      periodMonth: current,
      periodStartsAt: bounds.startsAt,
      periodEndsAt: bounds.endsAt,
      amountCents: 200_000,
      currency: "RUB",
      source: "self",
    });
    return "next";
  }
  const bounds = storagePeriodBounds(previous, 1);
  await db.insert(serviceOrders).values({
    id: crypto.randomUUID(),
    userId,
    kind: "storage",
    status: "active",
    periodMonth: previous,
    periodStartsAt: bounds.startsAt,
    periodEndsAt: bounds.endsAt,
    amountCents: 200_000,
    currency: "RUB",
    source: "self",
  });
  return "current";
}

export function pickPartialStartDay(month: string): number {
  return Math.min(18, daysInMonth(month));
}
