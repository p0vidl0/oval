import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listAdminMoney } from "@/lib/admin/money-queue";
import {
  createStorageOrder,
  staffAcceptServicePayment,
} from "@/lib/bike-services/service";
import { updateServiceTariff } from "@/lib/bike-services/tariffs";
import { db } from "@/lib/db/client";
import { registrations, serviceOrders } from "@/lib/db/schema";
import {
  currentClubMonth,
  shiftClubMonth,
} from "@/lib/domain/service-order/pricing";
import { cancelTrainingSession } from "@/lib/training/session-service";
import {
  seedPublishedAnnouncement,
  seedRegistration,
  seedUser,
} from "./helpers/seed";
import { useIntegrationDb } from "./helpers/setup";

const run = process.env.OVAL_INTEGRATION === "1" ? describe : describe.skip;

const now = new Date("2026-11-25T10:00:00+06:00");
const nov18 = new Date("2026-11-18T10:00:00+06:00");

run("admin money queue", () => {
  useIntegrationDb();

  it("unpaid: due training, pending rentals and storage; no-show stays out", async () => {
    await enable("storage");
    await enable("rental");
    const dueUser = await seedUser("money-due");
    const absentUser = await seedUser("money-absent");
    const rentalUser = await seedUser("money-rental");
    const storageUser = await seedUser("money-storage");

    const due = await seedPublishedAnnouncement({
      title: "Due",
      startsAt: new Date("2026-11-27T14:00:00+06:00"),
    });
    await seedRegistration(dueUser, due.sessionId, "due");
    await seedRegistration(absentUser, due.sessionId, "due");
    const [absentReg] = await db
      .select()
      .from(registrations)
      .where(eq(registrations.userId, absentUser));
    await db
      .update(registrations)
      .set({ attendance: "no_show" })
      .where(eq(registrations.id, absentReg?.id ?? ""));

    const past = await seedPublishedAnnouncement({
      title: "Past rental",
      startsAt: new Date("2026-11-20T14:00:00+06:00"),
    });
    await seedRegistration(rentalUser, past.sessionId);
    await db.insert(serviceOrders).values({
      id: crypto.randomUUID(),
      userId: rentalUser,
      kind: "rental",
      status: "pending",
      trainingSessionId: past.sessionId,
      amountCents: 60_000,
      currency: "RUB",
      source: "self",
    });

    const current = currentClubMonth(now);
    const next = shiftClubMonth(current, 1);
    expect(
      (
        await createStorageOrder({
          userId: storageUser,
          month: current,
          startDay: 18,
          now: nov18,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await createStorageOrder({
          userId: await seedUser("money-next"),
          month: next,
          startDay: 1,
          now,
        })
      ).ok,
    ).toBe(true);

    const lapsedUser = await seedUser("money-lapsed");
    const expired = shiftClubMonth(current, -1);
    expect(
      (
        await createStorageOrder({
          userId: lapsedUser,
          month: expired,
          startDay: 1,
          now: new Date("2026-10-10T10:00:00+06:00"),
        })
      ).ok,
    ).toBe(true);

    const unpaid = await listAdminMoney({
      tab: "unpaid",
      kind: "all",
      request: { page: 1, size: 50 },
      now,
    });
    const kinds = unpaid.items.map((row) => row.kind);
    expect(kinds).toContain("training");
    expect(kinds).toContain("rental");
    expect(kinds.filter((kind) => kind === "storage")).toHaveLength(2);
    expect(unpaid.items.some((row) => row.user.id === absentUser)).toBe(false);
    expect(unpaid.items.some((row) => row.user.id === lapsedUser)).toBe(false);

    const trainingsOnly = await listAdminMoney({
      tab: "unpaid",
      kind: "training",
      request: { page: 1, size: 50 },
      now,
    });
    expect(trainingsOnly.items.every((row) => row.kind === "training")).toBe(
      true,
    );
    expect(trainingsOnly.items.some((row) => row.user.id === dueUser)).toBe(
      true,
    );
    expect(trainingsOnly.items.some((row) => row.kind === "storage")).toBe(
      false,
    );
  });

  it("refunds: paid registration and paid rental on a cancelled training", async () => {
    await enable("rental");
    const refundUser = await seedUser("money-refund");
    const session = await seedPublishedAnnouncement({
      title: "Cancelled",
      startsAt: new Date("2026-11-28T14:00:00+06:00"),
    });
    await seedRegistration(refundUser, session.sessionId, "paid");
    await staffAcceptServicePayment({
      userId: refundUser,
      kind: "rental",
      sessionId: session.sessionId,
      method: "cash",
      actorUserId: await seedUser("money-staff"),
      now: nov18,
    });

    await cancelTrainingSession({
      sessionId: session.sessionId,
      reason: "дождь",
      post: { mode: "none", title: "", body: "" },
      actorUserId: null,
    });

    const refunds = await listAdminMoney({
      tab: "refunds",
      kind: "all",
      request: { page: 1, size: 50 },
      now,
    });
    const kinds = refunds.items.map((row) => row.kind);
    expect(kinds).toContain("training");
    expect(kinds).toContain("rental");
  });
});

async function enable(kind: "storage" | "rental") {
  const actorUserId = await seedUser(`tariff-${kind}`);
  const updated = await updateServiceTariff({
    kind,
    enabled: true,
    actorUserId,
  });
  expect(updated.ok).toBe(true);
}
