/**
 * Операции над тренировками и записями (без auth / revalidate — их делают server actions).
 * Доменные данные не удаляем: тренировка только отменяется, запись меняет статус.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { savePinnedForState } from "@/lib/admin/post-pinning";
import { insertServiceOrderEvents } from "@/lib/bike-services/events";
import { closeRentalsForSession } from "@/lib/bike-services/service";
import { db } from "@/lib/db/client";
import {
  feedPosts,
  payments,
  registrations,
  serviceOrders,
  trainingSessionEvents,
  trainingSessions,
} from "@/lib/db/schema";
import { insertRegistrationEvents } from "@/lib/domain/registration/events";
import { livePostCondition } from "@/lib/feed/publication";
import { allocatePostSlug, instantForNewPostSlug } from "@/lib/feed/slug";
import { getTrainingPaymentForRegistration } from "@/lib/payments/checkout";
import {
  claimRefundForRegistration,
  clearRefundClaim,
  isRefundClaimed,
  refundRegistrationInTx,
} from "@/lib/payments/refund-registration-db";
import { refundProviderPaymentIfNeeded } from "@/lib/payments/refund-with-provider";
import { buildTrainingRefundReceipt } from "@/lib/payments/reverse-capture";
import {
  closeStaleTbankCheckouts,
  rememberStaleTbankPaymentId,
} from "@/lib/payments/tbank/stale-checkout";
import { transferActiveEquipmentOrder } from "@/lib/payments/training-equipment-checkout";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type TrainingSchedule = {
  startsAt: Date;
  endsAt: Date | null;
  gatherAt: Date | null;
};

export type TrainingSettings = {
  title: string;
  priceCents: number;
  capacity: number;
  registrationEnabled: boolean;
  onlinePaymentEnabled: boolean;
};

/** Что делать с постом при переносе / отмене. */
export type ChangePostMode = "publish" | "draft" | "none";

export type ChangePostInput = {
  mode: ChangePostMode;
  title: string;
  body: string;
};

export class TrainingServiceError extends Error {}

function fail(message: string): never {
  throw new TrainingServiceError(message);
}

function validateSettings(settings: TrainingSettings) {
  if (!settings.title.trim()) fail("Укажите название тренировки");
  if (!Number.isFinite(settings.priceCents) || settings.priceCents < 0) {
    fail("Некорректная цена");
  }
  if (!Number.isInteger(settings.capacity) || settings.capacity < 1) {
    fail("Некорректный лимит мест");
  }
}

async function lockSession(tx: Tx, sessionId: string) {
  const rows = await tx
    .select()
    .from(trainingSessions)
    .where(eq(trainingSessions.id, sessionId))
    .for("update");
  return rows[0] ?? fail("Тренировка не найдена");
}

async function countRegistrations(
  tx: Tx,
  sessionId: string,
  options?: { activeOnly?: boolean },
) {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(registrations)
    .where(
      and(
        eq(registrations.trainingSessionId, sessionId),
        options?.activeOnly ? eq(registrations.status, "active") : undefined,
      ),
    );
  return rows[0]?.count ?? 0;
}

async function insertEvent(
  tx: Tx,
  event: {
    sessionId: string;
    kind: "created" | "updated" | "rescheduled" | "cancelled";
    payload?: Record<string, unknown>;
    postId?: string | null;
    actorUserId: string | null;
  },
) {
  await tx.insert(trainingSessionEvents).values({
    id: crypto.randomUUID(),
    sessionId: event.sessionId,
    kind: event.kind,
    payload: event.payload ?? {},
    postId: event.postId ?? null,
    actorUserId: event.actorUserId,
  });
}

async function insertChangePost(
  tx: Tx,
  params: {
    type: "training_rescheduled" | "training_cancelled";
    sessionId: string;
    post: ChangePostInput;
    actorUserId: string | null;
    meta?: Record<string, unknown>;
  },
): Promise<string | null> {
  if (params.post.mode === "none") return null;
  const id = crypto.randomUUID();
  const publish = params.post.mode === "publish";
  const publishedAt = publish ? new Date() : null;
  const slug = await allocatePostSlug(
    tx,
    instantForNewPostSlug({
      type: params.type,
      publishedAt,
    }),
  );
  await tx.insert(feedPosts).values({
    id,
    slug,
    type: params.type,
    title: params.post.title,
    body: params.post.body,
    status: publish ? "published" : "draft",
    publishedAt,
    authorUserId: params.actorUserId,
    relatedSessionId: params.sessionId,
    meta: params.meta ?? {},
  });
  return id;
}

export async function createTrainingSession(params: {
  settings: TrainingSettings;
  schedule: TrainingSchedule;
  announcement: {
    title: string;
    body: string;
    /** `null` — черновик; в будущем — отложенная публикация. */
    publishedAt: Date | null;
    pinned: boolean;
    publishToTelegram: boolean;
  } | null;
  actorUserId: string | null;
}): Promise<{ sessionId: string; announcementPostId: string | null }> {
  validateSettings(params.settings);
  const sessionId = crypto.randomUUID();
  const announcementPostId = params.announcement ? crypto.randomUUID() : null;

  await db.transaction(async (tx) => {
    await tx.insert(trainingSessions).values({
      id: sessionId,
      title: params.settings.title.trim(),
      startsAt: params.schedule.startsAt,
      endsAt: params.schedule.endsAt,
      gatherAt: params.schedule.gatherAt,
      priceCents: params.settings.priceCents,
      capacity: params.settings.capacity,
      registrationEnabled: params.settings.registrationEnabled,
      onlinePaymentEnabled: params.settings.onlinePaymentEnabled,
    });
    if (params.announcement && announcementPostId) {
      const a = params.announcement;
      const slug = await allocatePostSlug(
        tx,
        instantForNewPostSlug({
          type: "training_announcement",
          sessionStartsAt: params.schedule.startsAt,
          publishedAt: a.publishedAt,
        }),
      );
      await tx.insert(feedPosts).values({
        id: announcementPostId,
        slug,
        type: "training_announcement",
        title: a.title.trim() || params.settings.title.trim(),
        body: a.body,
        status: a.publishedAt ? "published" : "draft",
        publishedAt: a.publishedAt,
        authorUserId: params.actorUserId,
        relatedSessionId: sessionId,
        pinned: a.pinned,
        publishToTelegram: a.publishToTelegram,
      });
      await savePinnedForState(tx, announcementPostId, a.pinned, {
        status: a.publishedAt ? "published" : "draft",
        publishedAt: a.publishedAt,
      });
    }
    await insertEvent(tx, {
      sessionId,
      kind: "created",
      postId: announcementPostId,
      actorUserId: params.actorUserId,
    });
  });

  return { sessionId, announcementPostId };
}

/**
 * Параметры тренировки. Дату и время здесь можно менять, только пока на тренировку
 * никто не записывался и анонс не опубликован — иначе через {@link rescheduleTrainingSession}.
 */
export async function updateTrainingSettings(params: {
  sessionId: string;
  settings: TrainingSettings;
  schedule?: TrainingSchedule | null;
  actorUserId: string | null;
}) {
  validateSettings(params.settings);

  await db.transaction(async (tx) => {
    const before = await lockSession(tx, params.sessionId);
    if (before.status === "cancelled") fail("Тренировка отменена");

    const active = await countRegistrations(tx, params.sessionId, {
      activeOnly: true,
    });
    if (params.settings.capacity < active) {
      fail(`Лимит мест меньше числа записей (${active})`);
    }

    const scheduleChanged =
      params.schedule != null &&
      (params.schedule.startsAt.getTime() !== before.startsAt.getTime() ||
        (params.schedule.endsAt?.getTime() ?? null) !==
          (before.endsAt?.getTime() ?? null) ||
        (params.schedule.gatherAt?.getTime() ?? null) !==
          (before.gatherAt?.getTime() ?? null));
    if (scheduleChanged && !(await canEditScheduleInTx(tx, params.sessionId))) {
      fail("Дату и время меняйте через «Перенести»");
    }

    const next = {
      title: params.settings.title.trim(),
      priceCents: params.settings.priceCents,
      capacity: params.settings.capacity,
      registrationEnabled: params.settings.registrationEnabled,
      onlinePaymentEnabled: params.settings.onlinePaymentEnabled,
      ...(scheduleChanged && params.schedule
        ? {
            startsAt: params.schedule.startsAt,
            endsAt: params.schedule.endsAt,
            gatherAt: params.schedule.gatherAt,
          }
        : {}),
    };

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const [key, value] of Object.entries(next)) {
      const prev = before[key as keyof typeof before];
      const a = prev instanceof Date ? prev.toISOString() : prev;
      const b = value instanceof Date ? value.toISOString() : value;
      if (a !== b) changes[key] = { from: a ?? null, to: b ?? null };
    }
    if (Object.keys(changes).length === 0) return;

    await tx
      .update(trainingSessions)
      .set(next)
      .where(eq(trainingSessions.id, params.sessionId));
    await insertEvent(tx, {
      sessionId: params.sessionId,
      kind: "updated",
      payload: { changes },
      actorUserId: params.actorUserId,
    });
  });
}

async function canEditScheduleInTx(tx: Tx, sessionId: string) {
  const regs = await countRegistrations(tx, sessionId);
  if (regs > 0) return false;
  const published = await tx
    .select({ id: feedPosts.id })
    .from(feedPosts)
    .where(and(eq(feedPosts.relatedSessionId, sessionId), livePostCondition()))
    .limit(1);
  return published.length === 0;
}

/** Можно ли править дату/время в «Параметрах» (без поста о переносе). */
export async function canEditScheduleDirectly(sessionId: string) {
  return db.transaction((tx) => canEditScheduleInTx(tx, sessionId));
}

export async function rescheduleTrainingSession(params: {
  sessionId: string;
  schedule: TrainingSchedule;
  post: ChangePostInput;
  actorUserId: string | null;
}): Promise<{ postId: string | null }> {
  return db.transaction(async (tx) => {
    const before = await lockSession(tx, params.sessionId);
    if (before.status === "cancelled") fail("Тренировка отменена");

    const meta = {
      previousStartsAt: before.startsAt.toISOString(),
      previousEndsAt: before.endsAt?.toISOString() ?? null,
      newStartsAt: params.schedule.startsAt.toISOString(),
      newEndsAt: params.schedule.endsAt?.toISOString() ?? null,
    };

    await tx
      .update(trainingSessions)
      .set({
        startsAt: params.schedule.startsAt,
        endsAt: params.schedule.endsAt,
        gatherAt: params.schedule.gatherAt,
      })
      .where(eq(trainingSessions.id, params.sessionId));

    const postId = await insertChangePost(tx, {
      type: "training_rescheduled",
      sessionId: params.sessionId,
      post: params.post,
      actorUserId: params.actorUserId,
      meta,
    });
    await insertEvent(tx, {
      sessionId: params.sessionId,
      kind: "rescheduled",
      payload: meta,
      postId,
      actorUserId: params.actorUserId,
    });
    return { postId };
  });
}

/**
 * Отмена тренировки: неоплаченные и бесплатные записи снимаются, оплаченные
 * остаются — по ним админ оформляет возврат или перенос оплаты.
 */
export async function cancelTrainingSession(params: {
  sessionId: string;
  reason: string;
  post: ChangePostInput;
  actorUserId: string | null;
}): Promise<{ postId: string | null; releasedCount: number }> {
  return db.transaction(async (tx) => {
    const before = await lockSession(tx, params.sessionId);
    if (before.status === "cancelled") fail("Тренировка уже отменена");

    const now = new Date();
    await tx
      .update(trainingSessions)
      .set({
        status: "cancelled",
        cancelledAt: now,
        cancellationReason: params.reason.trim() || null,
      })
      .where(eq(trainingSessions.id, params.sessionId));

    const released = await tx
      .update(registrations)
      .set({
        status: "cancelled",
        cancelledBy: "session_cancelled",
        updatedAt: now,
      })
      .where(
        and(
          eq(registrations.trainingSessionId, params.sessionId),
          eq(registrations.status, "active"),
          inArray(registrations.paymentState, ["due", "free"]),
        ),
      )
      .returning({ id: registrations.id });
    await insertRegistrationEvents(
      tx,
      released.map((r) => ({
        registrationId: r.id,
        sessionId: params.sessionId,
        kind: "released" as const,
        actorUserId: params.actorUserId,
      })),
    );
    await closeRentalsForSession(tx, {
      sessionId: params.sessionId,
      reason: "session_cancelled",
      actorUserId: params.actorUserId,
      now,
    });

    const postId = await insertChangePost(tx, {
      type: "training_cancelled",
      sessionId: params.sessionId,
      post: params.post,
      actorUserId: params.actorUserId,
    });
    await insertEvent(tx, {
      sessionId: params.sessionId,
      kind: "cancelled",
      payload: {
        reason: params.reason.trim() || null,
        releasedRegistrations: released.length,
      },
      postId,
      actorUserId: params.actorUserId,
    });
    return { postId, releasedCount: released.length };
  });
}

async function transferRegistrationInTx(
  tx: Tx,
  fromRegistrationId: string,
  targetSessionId: string,
  actorUserId: string | null,
) {
  const fromRows = await tx
    .select()
    .from(registrations)
    .where(eq(registrations.id, fromRegistrationId))
    .for("update");
  const from = fromRows[0];
  if (!from || from.status !== "active" || from.paymentState !== "paid") {
    fail("Перенос возможен только с оплаченной записи");
  }
  const sourcePayment = await getTrainingPaymentForRegistration(
    fromRegistrationId,
    tx,
  );
  if (sourcePayment) {
    const lockedPay = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, sourcePayment.id))
      .for("update");
    if (isRefundClaimed(lockedPay[0]?.metadata ?? sourcePayment.metadata)) {
      fail("Сначала завершите возврат этой записи");
    }
  }
  if (from.trainingSessionId === targetSessionId) {
    fail("Выберите другую тренировку");
  }

  const target = await lockSession(tx, targetSessionId);
  if (target.status !== "scheduled") fail("Целевая тренировка отменена");

  const now = new Date();
  // Активная запись на целевую тренировку переиспользуется (ждала оплаты),
  // закрытые остаются в истории — тогда создаётся новая строка.
  const existing = await tx
    .select()
    .from(registrations)
    .where(
      and(
        eq(registrations.userId, from.userId),
        eq(registrations.trainingSessionId, targetSessionId),
        eq(registrations.status, "active"),
      ),
    )
    .for("update");
  const targetReg = existing[0];
  if (targetReg && targetReg.paymentState !== "due") {
    fail("Участник уже оплатил целевую тренировку");
  }
  const targetRegistrationId = targetReg?.id ?? crypto.randomUUID();
  if (targetReg) {
    await tx
      .update(registrations)
      .set({
        paymentState: "paid",
        transferredFromRegistrationId: fromRegistrationId,
        updatedAt: now,
      })
      .where(eq(registrations.id, targetReg.id));
  } else {
    await tx.insert(registrations).values({
      id: targetRegistrationId,
      userId: from.userId,
      trainingSessionId: targetSessionId,
      status: "active",
      paymentState: "paid",
      transferredFromRegistrationId: fromRegistrationId,
    });
  }

  await tx
    .update(registrations)
    .set({
      status: "cancelled",
      cancelledBy: "transferred",
      paymentState: "moved",
      updatedAt: now,
    })
    .where(eq(registrations.id, fromRegistrationId));
  await insertRegistrationEvents(tx, [
    {
      registrationId: fromRegistrationId,
      sessionId: from.trainingSessionId,
      kind: "transferred_out",
      payload: { toRegistrationId: targetRegistrationId, targetSessionId },
      actorUserId,
    },
    {
      registrationId: targetRegistrationId,
      sessionId: targetSessionId,
      kind: "transferred_in",
      payload: {
        fromRegistrationId,
        fromSessionId: from.trainingSessionId,
      },
      actorUserId,
    },
  ]);

  const equipment = await transferActiveEquipmentOrder(tx, {
    userId: from.userId,
    fromSessionId: from.trainingSessionId,
    targetSessionId,
    now,
  });
  if (!equipment.ok) fail(equipment.error);

  await closeDestinationPendingPayment(tx, {
    targetRegistrationId,
    now,
  });

  return {
    fromSessionId: from.trainingSessionId,
    destPaymentId: await destinationPaymentId(tx, targetRegistrationId),
  };
}

async function destinationPaymentId(tx: Tx, registrationId: string) {
  const rows = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.registrationId, registrationId))
    .limit(1);
  return rows[0]?.id ?? null;
}

async function closeDestinationPendingPayment(
  tx: Tx,
  params: {
    targetRegistrationId: string;
    now: Date;
  },
) {
  const payRows = await tx
    .select()
    .from(payments)
    .where(eq(payments.registrationId, params.targetRegistrationId))
    .for("update");
  const payment = payRows[0];
  if (!payment || payment.status === "succeeded") return;
  await closePendingBundledRental(tx, {
    payment,
    now: params.now,
  });
  if (payment.status === "cancelled") return;
  const metadata = rememberStaleTbankPaymentId(
    { ...(payment.metadata ?? {}) },
    payment.externalId,
  );
  await tx
    .update(payments)
    .set({
      status: "cancelled",
      metadata,
      externalId: null,
      updatedAt: params.now,
    })
    .where(eq(payments.id, payment.id));
}

async function closePendingBundledRental(
  tx: Tx,
  params: {
    payment: typeof payments.$inferSelect;
    now: Date;
  },
) {
  const orderId =
    typeof params.payment.metadata?.equipmentOrderId === "string"
      ? params.payment.metadata.equipmentOrderId
      : null;
  if (!orderId) return;
  const orderRows = await tx
    .select()
    .from(serviceOrders)
    .where(eq(serviceOrders.id, orderId))
    .for("update");
  const order = orderRows[0];
  if (!order || order.kind !== "rental" || order.status !== "pending") return;
  await tx
    .update(serviceOrders)
    .set({
      status: "cancelled",
      cancelledBy: "admin",
      updatedAt: params.now,
    })
    .where(eq(serviceOrders.id, order.id));
  await insertServiceOrderEvents(tx, [
    {
      orderId: order.id,
      kind: "cancelled",
      actorUserId: null,
      payload: { cancelledBy: "admin", reason: "transfer_target" },
    },
  ]);
}

export async function refundRegistration(params: {
  registrationId: string;
  actorUserId: string | null;
}): Promise<{ sessionId: string }> {
  const claimed = await claimRefundForRegistration(params.registrationId);
  if (claimed.kind === "already") {
    return { sessionId: claimed.sessionId };
  }
  const pay = claimed.payment;
  if (pay) {
    const receipt = await buildTrainingRefundReceipt(pay.id, pay.amountCents);
    const bank = await refundProviderPaymentIfNeeded(
      pay.id,
      receipt
        ? { amountCents: pay.amountCents, receipt }
        : { amountCents: pay.amountCents },
    );
    if (!bank.ok) {
      await clearRefundClaim(pay.id, claimed.claimId);
      fail(bank.error);
    }
  }
  const sessionId = await db.transaction((tx) =>
    refundRegistrationInTx(tx, params.registrationId, params.actorUserId),
  );
  return { sessionId };
}

export async function transferRegistration(params: {
  registrationId: string;
  targetSessionId: string;
  actorUserId: string | null;
}): Promise<{ fromSessionId: string }> {
  const result = await db.transaction((tx) =>
    transferRegistrationInTx(
      tx,
      params.registrationId,
      params.targetSessionId,
      params.actorUserId,
    ),
  );
  if (result.destPaymentId) {
    await closeStaleTbankCheckouts(result.destPaymentId);
  }
  return { fromSessionId: result.fromSessionId };
}

async function paidRegistrationIds(tx: Tx, sessionId: string) {
  const rows = await tx
    .select({ id: registrations.id })
    .from(registrations)
    .where(
      and(
        eq(registrations.trainingSessionId, sessionId),
        eq(registrations.status, "active"),
        eq(registrations.paymentState, "paid"),
      ),
    );
  return rows.map((r) => r.id);
}

/** Возврат всем оплатившим (для отменённой тренировки). */
export async function refundAllPaid(params: {
  sessionId: string;
  actorUserId: string | null;
}): Promise<{ count: number }> {
  const ids = await db.transaction(async (tx) =>
    paidRegistrationIds(tx, params.sessionId),
  );
  let count = 0;
  for (const id of ids) {
    await refundRegistration({
      registrationId: id,
      actorUserId: params.actorUserId,
    });
    count += 1;
  }
  return { count };
}

/** Перенос оплаты всех оплативших на другую тренировку. */
export async function transferAllPaid(params: {
  sessionId: string;
  targetSessionId: string;
  actorUserId: string | null;
}): Promise<{ count: number }> {
  const destPaymentIds: string[] = [];
  const result = await db.transaction(async (tx) => {
    const ids = await paidRegistrationIds(tx, params.sessionId);
    for (const id of ids) {
      const moved = await transferRegistrationInTx(
        tx,
        id,
        params.targetSessionId,
        params.actorUserId,
      );
      if (moved.destPaymentId) destPaymentIds.push(moved.destPaymentId);
    }
    return { count: ids.length };
  });
  for (const paymentId of destPaymentIds) {
    await closeStaleTbankCheckouts(paymentId);
  }
  return result;
}
