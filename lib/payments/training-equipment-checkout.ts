/**
 * Инвентарь клуба в одном платеже с тренировкой.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { insertServiceOrderEvents } from "@/lib/bike-services/events";
import { readBikeRentalPriceCents } from "@/lib/config/bike-services";
import { db } from "@/lib/db/client";
import {
  payments,
  registrations,
  serviceOrders,
  serviceTariffs,
  trainingSessions,
} from "@/lib/db/schema";
import {
  countHeldRentalSeats,
  type RentalSeatHoldContext,
} from "@/lib/domain/service-order/rental-capacity";
import { paymentPurpose } from "@/lib/payments/purpose";
import {
  isTbankInitInFlight,
  TBANK_INIT_BUSY_MESSAGE,
} from "@/lib/payments/tbank/init-lock";
import { rememberStaleTbankPaymentId } from "@/lib/payments/tbank/stale-checkout";
import {
  clearTbankReuseFields,
  mergeTrainingEquipmentMeta,
  readTrainingEquipmentMeta,
  trainingCheckoutSignature,
} from "@/lib/payments/training-equipment-metadata";
import {
  isBikeRentalOfferEnabled,
  isBikeRentalOfferEnabledTx,
} from "@/lib/user-settings/queries";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type TrainingCheckoutEquipmentView = {
  showChoice: boolean;
  equipmentPriceCents: number;
  equipmentSelectable: boolean;
  equipmentUnavailableReason: string | null;
  trainingPriceCents: number;
  currency: string;
  /** Уже оплачен отдельный заказ аренды — цену не прибавляем. */
  legacyActiveEquipment: boolean;
};

export async function loadTrainingCheckoutEquipmentView(params: {
  userId: string;
  sessionId: string;
  trainingPriceCents: number;
  currency: string;
  now?: Date;
}): Promise<TrainingCheckoutEquipmentView> {
  const now = params.now ?? new Date();
  const [offerOn, tariffRows, userOrders] = await Promise.all([
    isBikeRentalOfferEnabled(params.userId),
    db.select().from(serviceTariffs).where(eq(serviceTariffs.kind, "rental")),
    db
      .select()
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.userId, params.userId),
          eq(serviceOrders.trainingSessionId, params.sessionId),
          eq(serviceOrders.kind, "rental"),
          inArray(serviceOrders.status, ["pending", "active"]),
        ),
      ),
  ]);
  const tariff = tariffRows[0];
  const equipmentPriceCents = readBikeRentalPriceCents();
  const legacyActiveEquipment = userOrders.some((o) => o.status === "active");
  const showChoice =
    offerOn && Boolean(tariff?.enabled) && !legacyActiveEquipment;

  let equipmentSelectable = showChoice;
  let equipmentUnavailableReason: string | null = null;
  if (showChoice && tariff?.rentalCapacity != null) {
    const ctx = await loadRentalSeatHoldContext(params.sessionId);
    const open = await db
      .select({
        id: serviceOrders.id,
        status: serviceOrders.status,
        createdAt: serviceOrders.createdAt,
      })
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.trainingSessionId, params.sessionId),
          eq(serviceOrders.kind, "rental"),
          inArray(serviceOrders.status, ["pending", "active"]),
        ),
      );
    const ownPending = userOrders.find((o) => o.status === "pending")?.id;
    const others = open.filter((row) => row.id !== ownPending);
    const taken = countHeldRentalSeats(others, now, ctx);
    if (taken >= tariff.rentalCapacity) {
      equipmentSelectable = false;
      equipmentUnavailableReason = "Велосипедов клуба не осталось";
    }
  }

  return {
    showChoice,
    equipmentPriceCents,
    equipmentSelectable,
    equipmentUnavailableReason,
    trainingPriceCents: params.trainingPriceCents,
    currency: params.currency,
    legacyActiveEquipment,
  };
}

export const BUNDLED_EQUIPMENT_MESSAGE =
  "Инвентарь оплачивается вместе с тренировкой";

export async function findTrainingPaymentForEquipmentOrder(
  orderId: string,
): Promise<typeof payments.$inferSelect | null> {
  return findTrainingPaymentForEquipmentOrderTx(db, orderId);
}

export async function findTrainingPaymentForEquipmentOrderTx(
  executor: { select: typeof db.select },
  orderId: string,
): Promise<typeof payments.$inferSelect | null> {
  const rows = await executor
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.kind, "training"),
        sql`${payments.metadata}->>'equipmentOrderId' = ${orderId}`,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function isEquipmentOrderBundledWithTrainingPayment(
  orderId: string,
): Promise<boolean> {
  const payment = await findTrainingPaymentForEquipmentOrder(orderId);
  return (
    payment != null &&
    (payment.status === "pending" || payment.status === "failed")
  );
}

export async function isEquipmentOrderLinkedToTrainingPayment(
  orderId: string,
): Promise<boolean> {
  return (await findTrainingPaymentForEquipmentOrder(orderId)) != null;
}

export async function isEquipmentOrderLinkedToTrainingPaymentTx(
  tx: { select: typeof db.select },
  orderId: string,
): Promise<boolean> {
  return (await findTrainingPaymentForEquipmentOrderTx(tx, orderId)) != null;
}

export async function listEquipmentOrderIdsLinkedToTrainingPayments(
  orderIds: string[],
): Promise<Set<string>> {
  const linked = new Set<string>();
  if (orderIds.length === 0) return linked;
  const rows = await db
    .select({ metadata: payments.metadata })
    .from(payments)
    .where(eq(payments.kind, "training"));
  const wanted = new Set(orderIds);
  for (const row of rows) {
    const orderId =
      typeof row.metadata?.equipmentOrderId === "string"
        ? row.metadata.equipmentOrderId
        : null;
    if (orderId && wanted.has(orderId)) linked.add(orderId);
  }
  return linked;
}

export async function trainingPaymentMethodsForEquipmentOrders(
  orderIds: string[],
): Promise<Map<string, (typeof payments.$inferSelect)["method"]>> {
  const methods = new Map<string, (typeof payments.$inferSelect)["method"]>();
  if (orderIds.length === 0) return methods;
  const rows = await db
    .select({
      method: payments.method,
      metadata: payments.metadata,
    })
    .from(payments)
    .where(eq(payments.kind, "training"));
  const wanted = new Set(orderIds);
  for (const row of rows) {
    const orderId =
      typeof row.metadata?.equipmentOrderId === "string"
        ? row.metadata.equipmentOrderId
        : null;
    if (orderId && wanted.has(orderId)) methods.set(orderId, row.method);
  }
  return methods;
}

export async function applyTrainingCheckoutChoice(params: {
  registrationId: string;
  userId: string;
  withEquipment: boolean;
  now?: Date;
}): Promise<
  | {
      ok: true;
      paymentId: string;
      amountCents: number;
      purpose: ReturnType<typeof paymentPurpose>;
      checkoutSignature: string;
      invalidateTbankReuse: boolean;
    }
  | { ok: false; error: string }
> {
  const now = params.now ?? new Date();
  return db.transaction(async (tx) => {
    const regRows = await tx
      .select({
        registration: registrations,
        session: trainingSessions,
      })
      .from(registrations)
      .innerJoin(
        trainingSessions,
        eq(registrations.trainingSessionId, trainingSessions.id),
      )
      .where(eq(registrations.id, params.registrationId))
      .for("update");
    const row = regRows[0];
    if (!row || row.registration.userId !== params.userId) {
      return { ok: false as const, error: "Запись не найдена" };
    }
    if (
      row.registration.status !== "active" ||
      row.registration.paymentState !== "due"
    ) {
      return { ok: false as const, error: "Запись недоступна для оплаты" };
    }

    const payRows = await tx
      .select()
      .from(payments)
      .where(eq(payments.registrationId, params.registrationId))
      .for("update");
    const payment = payRows[0];
    if (!payment || payment.status === "succeeded") {
      return { ok: false as const, error: "Платёж недоступен" };
    }
    if (isTbankInitInFlight(payment.metadata)) {
      return { ok: false as const, error: TBANK_INIT_BUSY_MESSAGE };
    }

    const prev = readTrainingEquipmentMeta(payment.metadata);
    const trainingCents = row.session.priceCents;

    if (!params.withEquipment) {
      await releaseBundledEquipmentOrder(tx, {
        paymentId: payment.id,
        equipmentOrderId: prev.equipmentOrderId,
        actorUserId: params.userId,
        now,
      });
      const amountCents = trainingCents;
      const purpose = paymentPurpose({
        kind: "training",
        registrationId: params.registrationId,
        session: {
          id: row.session.id,
          title: row.session.title,
          startsAt: row.session.startsAt,
        },
        withEquipment: false,
      });
      const checkoutSignature = trainingCheckoutSignature({
        amountCents,
        purpose,
      });
      const invalidateTbankReuse =
        payment.amountCents !== amountCents ||
        prev.withEquipment ||
        prev.tbankCheckoutSignature !== checkoutSignature;
      const metadata = rememberStaleIfInvalidated(
        mergeTrainingEquipmentMeta(
          invalidateTbankReuse
            ? clearTbankReuseFields(payment.metadata ?? {})
            : (payment.metadata ?? {}),
          {
            withEquipment: false,
            equipmentCents: 0,
            equipmentOrderId: null,
            tbankCheckoutSignature: checkoutSignature,
          },
        ),
        invalidateTbankReuse,
        payment.externalId,
      );
      await tx
        .update(payments)
        .set({
          amountCents,
          metadata,
          ...(invalidateTbankReuse
            ? { externalId: null, updatedAt: now }
            : { updatedAt: now }),
        })
        .where(eq(payments.id, payment.id));
      return {
        ok: true as const,
        paymentId: payment.id,
        amountCents,
        purpose,
        checkoutSignature,
        invalidateTbankReuse,
      };
    }

    const offerOn = await isBikeRentalOfferEnabledTx(tx, params.userId);
    if (!offerOn) {
      return {
        ok: false as const,
        error: "Вы отключили предложение инвентаря",
      };
    }
    const tariffRows = await tx
      .select()
      .from(serviceTariffs)
      .where(eq(serviceTariffs.kind, "rental"));
    const tariff = tariffRows[0];
    if (!tariff?.enabled) {
      return { ok: false as const, error: "Инвентарь сейчас не оформляется" };
    }

    const existingActive = await tx
      .select({ id: serviceOrders.id })
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.userId, params.userId),
          eq(serviceOrders.trainingSessionId, row.session.id),
          eq(serviceOrders.kind, "rental"),
          eq(serviceOrders.status, "active"),
        ),
      )
      .limit(1);
    if (existingActive[0]) {
      return {
        ok: false as const,
        error: "Инвентарь для этой тренировки уже оплачен",
      };
    }

    const equipmentCents = readBikeRentalPriceCents();
    let equipmentOrderId = prev.equipmentOrderId;
    if (equipmentOrderId) {
      const owned = await tx
        .select()
        .from(serviceOrders)
        .where(eq(serviceOrders.id, equipmentOrderId))
        .for("update");
      const order = owned[0];
      if (
        !order ||
        order.userId !== params.userId ||
        order.trainingSessionId !== row.session.id ||
        order.status === "cancelled" ||
        order.status === "refunded"
      ) {
        equipmentOrderId = null;
      } else if (order.status === "pending") {
        equipmentOrderId = order.id;
      } else {
        equipmentOrderId = null;
      }
    }

    if (!equipmentOrderId) {
      const pendingOwn = await tx
        .select()
        .from(serviceOrders)
        .where(
          and(
            eq(serviceOrders.userId, params.userId),
            eq(serviceOrders.trainingSessionId, row.session.id),
            eq(serviceOrders.kind, "rental"),
            eq(serviceOrders.status, "pending"),
          ),
        )
        .for("update");
      const pending = pendingOwn[0];
      if (pending) {
        const hasServicePayment = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(
            and(
              eq(payments.serviceOrderId, pending.id),
              inArray(payments.status, ["pending", "failed"]),
            ),
          )
          .limit(1);
        if (hasServicePayment[0]) {
          return {
            ok: false as const,
            error: "Сначала завершите оплату инвентаря или отмените заказ",
          };
        }
        equipmentOrderId = pending.id;
      } else {
        const gate = await assertEquipmentSeatAvailable(tx, {
          sessionId: row.session.id,
          now,
          excludeOrderId: null,
        });
        if (!gate.ok) return gate;
        equipmentOrderId = crypto.randomUUID();
        await tx.insert(serviceOrders).values({
          id: equipmentOrderId,
          userId: params.userId,
          kind: "rental",
          status: "pending",
          trainingSessionId: row.session.id,
          amountCents: equipmentCents,
          currency: "RUB",
          source: "self",
          createdAt: now,
        });
        await insertServiceOrderEvents(tx, [
          {
            orderId: equipmentOrderId,
            kind: "created",
            actorUserId: params.userId,
            payload: {
              sessionId: row.session.id,
              amountCents: equipmentCents,
              bundledWithTraining: true,
            },
          },
        ]);
      }
    }
    const gate = await assertEquipmentSeatAvailable(tx, {
      sessionId: row.session.id,
      now,
      excludeOrderId: equipmentOrderId,
    });
    if (!gate.ok) return gate;

    const amountCents = trainingCents + equipmentCents;
    const purpose = paymentPurpose({
      kind: "training",
      registrationId: params.registrationId,
      session: {
        id: row.session.id,
        title: row.session.title,
        startsAt: row.session.startsAt,
      },
      withEquipment: true,
    });
    const checkoutSignature = trainingCheckoutSignature({
      amountCents,
      purpose,
    });
    const invalidateTbankReuse =
      payment.amountCents !== amountCents ||
      !prev.withEquipment ||
      prev.equipmentOrderId !== equipmentOrderId ||
      prev.tbankCheckoutSignature !== checkoutSignature;
    const metadata = rememberStaleIfInvalidated(
      mergeTrainingEquipmentMeta(
        invalidateTbankReuse
          ? clearTbankReuseFields(payment.metadata ?? {})
          : (payment.metadata ?? {}),
        {
          withEquipment: true,
          equipmentCents,
          equipmentOrderId,
          tbankCheckoutSignature: checkoutSignature,
        },
      ),
      invalidateTbankReuse,
      payment.externalId,
    );
    await tx
      .update(payments)
      .set({
        amountCents,
        metadata,
        ...(invalidateTbankReuse
          ? { externalId: null, updatedAt: now }
          : { updatedAt: now }),
      })
      .where(eq(payments.id, payment.id));

    return {
      ok: true as const,
      paymentId: payment.id,
      amountCents,
      purpose,
      checkoutSignature,
      invalidateTbankReuse,
    };
  });
}

function rememberStaleIfInvalidated(
  metadata: Record<string, unknown>,
  invalidate: boolean,
  externalId: string | null,
): Record<string, unknown> {
  if (!invalidate) return metadata;
  return rememberStaleTbankPaymentId(metadata, externalId);
}

async function releaseBundledEquipmentOrder(
  tx: Tx,
  params: {
    paymentId: string;
    equipmentOrderId: string | null;
    actorUserId: string;
    now: Date;
  },
) {
  if (!params.equipmentOrderId) return;
  const rows = await tx
    .select()
    .from(serviceOrders)
    .where(eq(serviceOrders.id, params.equipmentOrderId))
    .for("update");
  const order = rows[0];
  if (!order || order.status !== "pending") return;
  const linked = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.id, params.paymentId),
        sql`${payments.metadata}->>'equipmentOrderId' = ${order.id}`,
      ),
    )
    .limit(1);
  if (!linked[0]) return;
  await tx
    .update(serviceOrders)
    .set({
      status: "cancelled",
      cancelledBy: "user",
      updatedAt: params.now,
    })
    .where(eq(serviceOrders.id, order.id));
  await insertServiceOrderEvents(tx, [
    {
      orderId: order.id,
      kind: "cancelled",
      actorUserId: params.actorUserId,
      payload: { cancelledBy: "user", reason: "training_checkout" },
    },
  ]);
}

async function assertEquipmentSeatAvailable(
  tx: Tx,
  params: {
    sessionId: string;
    now: Date;
    excludeOrderId: string | null;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const tariffRows = await tx
    .select()
    .from(serviceTariffs)
    .where(eq(serviceTariffs.kind, "rental"));
  const tariff = tariffRows[0];
  if (tariff?.rentalCapacity == null) return { ok: true };
  const ctx = await loadRentalSeatHoldContextTx(tx, params.sessionId);
  const open = await tx
    .select({
      id: serviceOrders.id,
      status: serviceOrders.status,
      createdAt: serviceOrders.createdAt,
    })
    .from(serviceOrders)
    .where(
      and(
        eq(serviceOrders.trainingSessionId, params.sessionId),
        eq(serviceOrders.kind, "rental"),
        inArray(serviceOrders.status, ["pending", "active"]),
      ),
    );
  const others = params.excludeOrderId
    ? open.filter((row) => row.id !== params.excludeOrderId)
    : open;
  const taken = countHeldRentalSeats(others, params.now, ctx);
  if (taken >= tariff.rentalCapacity) {
    return { ok: false, error: "Велосипедов клуба не осталось" };
  }
  return { ok: true };
}

export async function loadRentalSeatHoldContext(
  sessionId: string,
): Promise<RentalSeatHoldContext> {
  return db.transaction((tx) => loadRentalSeatHoldContextTx(tx, sessionId));
}

export async function loadRentalSeatHoldContextTx(
  tx: Tx,
  sessionId: string,
): Promise<RentalSeatHoldContext> {
  const rows = await tx
    .select({ orderId: serviceOrders.id })
    .from(serviceOrders)
    .innerJoin(
      payments,
      sql`${payments.metadata}->>'equipmentOrderId' = ${serviceOrders.id}`,
    )
    .where(
      and(
        eq(serviceOrders.trainingSessionId, sessionId),
        eq(serviceOrders.kind, "rental"),
        eq(serviceOrders.status, "pending"),
        eq(payments.kind, "training"),
        eq(payments.status, "pending"),
      ),
    );
  return {
    paymentHeldOrderIds: new Set(rows.map((r) => r.orderId)),
  };
}

export async function transferActiveEquipmentOrder(
  tx: Tx,
  params: {
    userId: string;
    fromSessionId: string;
    targetSessionId: string;
    now: Date;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rows = await tx
    .select()
    .from(serviceOrders)
    .where(
      and(
        eq(serviceOrders.userId, params.userId),
        eq(serviceOrders.trainingSessionId, params.fromSessionId),
        eq(serviceOrders.kind, "rental"),
        eq(serviceOrders.status, "active"),
      ),
    )
    .for("update");
  const order = rows[0];
  if (!order) return { ok: true };

  const destRows = await tx
    .select()
    .from(serviceOrders)
    .where(
      and(
        eq(serviceOrders.userId, params.userId),
        eq(serviceOrders.trainingSessionId, params.targetSessionId),
        eq(serviceOrders.kind, "rental"),
        inArray(serviceOrders.status, ["pending", "active"]),
      ),
    )
    .for("update");
  const dest = destRows[0];
  if (dest?.status === "active") {
    return {
      ok: false,
      error: "На целевой тренировке инвентарь уже оформлен",
    };
  }
  if (dest?.status === "pending") {
    await tx
      .update(serviceOrders)
      .set({
        status: "cancelled",
        cancelledBy: "admin",
        updatedAt: params.now,
      })
      .where(eq(serviceOrders.id, dest.id));
    await insertServiceOrderEvents(tx, [
      {
        orderId: dest.id,
        kind: "cancelled",
        actorUserId: null,
        payload: { cancelledBy: "admin", reason: "transfer_target" },
      },
    ]);
    await clearDestinationCheckoutEquipment(tx, {
      userId: params.userId,
      sessionId: params.targetSessionId,
      equipmentOrderId: dest.id,
      now: params.now,
    });
  }

  const gate = await assertEquipmentSeatAvailable(tx, {
    sessionId: params.targetSessionId,
    now: params.now,
    excludeOrderId: null,
  });
  if (!gate.ok) return gate;
  await tx
    .update(serviceOrders)
    .set({
      trainingSessionId: params.targetSessionId,
      updatedAt: params.now,
    })
    .where(eq(serviceOrders.id, order.id));
  return { ok: true };
}

async function clearDestinationCheckoutEquipment(
  tx: Tx,
  params: {
    userId: string;
    sessionId: string;
    equipmentOrderId: string;
    now: Date;
  },
) {
  const destRegs = await tx
    .select({ id: registrations.id })
    .from(registrations)
    .where(
      and(
        eq(registrations.userId, params.userId),
        eq(registrations.trainingSessionId, params.sessionId),
        eq(registrations.status, "active"),
      ),
    )
    .limit(1);
  const destReg = destRegs[0];
  if (!destReg) return;
  const payRows = await tx
    .select()
    .from(payments)
    .where(eq(payments.registrationId, destReg.id))
    .for("update");
  const payment = payRows[0];
  if (!payment || payment.status === "succeeded") return;
  const meta = readTrainingEquipmentMeta(payment.metadata);
  if (meta.equipmentOrderId !== params.equipmentOrderId) return;
  const sessionRows = await tx
    .select({
      id: trainingSessions.id,
      title: trainingSessions.title,
      startsAt: trainingSessions.startsAt,
      priceCents: trainingSessions.priceCents,
    })
    .from(trainingSessions)
    .where(eq(trainingSessions.id, params.sessionId))
    .limit(1);
  const session = sessionRows[0];
  if (!session) return;
  const purpose = paymentPurpose({
    kind: "training",
    registrationId: destReg.id,
    session,
    withEquipment: false,
  });
  const checkoutSignature = trainingCheckoutSignature({
    amountCents: session.priceCents,
    purpose,
  });
  const metadata = rememberStaleTbankPaymentId(
    mergeTrainingEquipmentMeta(clearTbankReuseFields(payment.metadata ?? {}), {
      withEquipment: false,
      equipmentCents: 0,
      equipmentOrderId: null,
      tbankCheckoutSignature: checkoutSignature,
    }),
    payment.externalId,
  );
  await tx
    .update(payments)
    .set({
      amountCents: session.priceCents,
      metadata,
      externalId: null,
      updatedAt: params.now,
    })
    .where(eq(payments.id, payment.id));
}

export async function refundBundledEquipmentForTrainingPayment(
  tx: Tx,
  params: {
    paymentId: string;
    actorUserId: string | null;
    now: Date;
  },
): Promise<string | null> {
  const payRows = await tx
    .select()
    .from(payments)
    .where(eq(payments.id, params.paymentId))
    .for("update");
  const payment = payRows[0];
  if (!payment) return null;
  const meta = readTrainingEquipmentMeta(payment.metadata);
  if (!meta.equipmentOrderId) return null;
  const orderRows = await tx
    .select()
    .from(serviceOrders)
    .where(eq(serviceOrders.id, meta.equipmentOrderId))
    .for("update");
  const order = orderRows[0];
  if (!order || order.status !== "active")
    return order?.trainingSessionId ?? null;
  await tx
    .update(serviceOrders)
    .set({
      status: "refunded",
      refundedAmountCents: order.amountCents,
      refundedAt: params.now,
      refundedBy: params.actorUserId,
      updatedAt: params.now,
    })
    .where(eq(serviceOrders.id, order.id));
  await insertServiceOrderEvents(tx, [
    {
      orderId: order.id,
      kind: "refunded",
      actorUserId: params.actorUserId,
      payload: {
        amountCents: order.amountCents,
        source: "training_refund",
        paymentId: payment.id,
      },
    },
  ]);
  return order.trainingSessionId;
}
