import { and, eq } from "drizzle-orm";
import { recordServerEvent } from "@/lib/analytics/record-event";
import { applyServiceOrderEffects } from "@/lib/app/effects";
import { insertServiceOrderEvents } from "@/lib/bike-services/events";
import {
  lockServiceOrderForPayment,
  validateServiceOrderPayment,
} from "@/lib/bike-services/payability";
import { db } from "@/lib/db/client";
import {
  payments,
  paymentWebhookDeliveries,
  registrations,
  serviceOrders,
} from "@/lib/db/schema";
import { insertRegistrationEvents } from "@/lib/domain/registration/events";
import {
  reverseOrphanServiceCapture,
  reverseOrphanTrainingCapture,
} from "@/lib/payments/reverse-capture";
import { readTrainingEquipmentMeta } from "@/lib/payments/training-equipment-metadata";
import { publishSessionRegistrationsChanged } from "@/lib/realtime/publish-session-registrations-changed";

export type ConfirmPaymentResult =
  | { ok: true; alreadyProcessed: boolean; paymentId: string }
  | { ok: false; error: string };

class ServicePaymentRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServicePaymentRejected";
  }
}

class TrainingPaymentRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrainingPaymentRejected";
  }
}

/**
 * Idempotent: webhook retries and duplicate admin clicks are safe.
 */
export async function confirmPaymentSucceeded(params: {
  paymentId: string;
  provider: string;
  externalId?: string;
  webhookDeliveryId?: string;
  webhookPayload?: Record<string, unknown>;
  /** Кто подтвердил: webhook провайдера или админ («Оплачено на месте», mock). */
  source?: "webhook" | "admin_onsite" | "admin_mock";
  actorUserId?: string | null;
  /** Способ оплаты; без него остаётся тот, с которым создан платёж. */
  method?: "online" | "cash" | "bank_transfer";
  now?: Date;
}): Promise<ConfirmPaymentResult> {
  if (params.webhookDeliveryId) {
    const deliveryKey = `${params.provider}:${params.webhookDeliveryId}`;
    const existing = await db
      .select()
      .from(paymentWebhookDeliveries)
      .where(eq(paymentWebhookDeliveries.id, deliveryKey))
      .limit(1);
    if (existing[0]) {
      return {
        ok: true,
        alreadyProcessed: true,
        paymentId: existing[0].paymentId ?? params.paymentId,
      };
    }
  }

  const paymentRows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, params.paymentId))
    .limit(1);
  const payment = paymentRows[0];
  if (!payment) {
    return { ok: false, error: "Payment not found" };
  }
  if (payment.provider !== params.provider) {
    return { ok: false, error: "Provider mismatch" };
  }

  if (payment.status === "succeeded") {
    return { ok: true, alreadyProcessed: true, paymentId: payment.id };
  }
  if (
    payment.status === "cancelled" &&
    typeof payment.metadata?.autoRefundReason === "string"
  ) {
    return { ok: true, alreadyProcessed: true, paymentId: payment.id };
  }
  if (payment.status !== "pending" && payment.status !== "failed") {
    return { ok: false, error: `Payment status is ${payment.status}` };
  }

  const now = params.now ?? new Date();
  let rentalSessionId: string | null = null;

  try {
    await db.transaction(async (tx) => {
      let activateOrderId: string | null = null;
      if (payment.serviceOrderId) {
        const locked = await lockServiceOrderForPayment(
          tx,
          payment.serviceOrderId,
        );
        if (!locked) {
          throw new ServicePaymentRejected("Заказ не найден");
        }
        const gate = await validateServiceOrderPayment(tx, locked, now);
        if (!gate.ok) {
          throw new ServicePaymentRejected(gate.error);
        }
        if (locked.status === "pending") {
          activateOrderId = locked.id;
          rentalSessionId = locked.trainingSessionId;
        } else if (locked.status === "active") {
          rentalSessionId = locked.trainingSessionId;
        }
      }

      if (payment.kind === "training" && payment.registrationId) {
        const regRows = await tx
          .select()
          .from(registrations)
          .where(eq(registrations.id, payment.registrationId))
          .for("update");
        const registration = regRows[0];
        if (
          !registration ||
          registration.status !== "active" ||
          registration.paymentState !== "due"
        ) {
          throw new TrainingPaymentRejected("Запись недоступна для оплаты");
        }
      }

      if (params.webhookDeliveryId) {
        const deliveryKey = `${params.provider}:${params.webhookDeliveryId}`;
        await tx.insert(paymentWebhookDeliveries).values({
          id: deliveryKey,
          provider: params.provider,
          paymentId: payment.id,
          payload: params.webhookPayload ?? {},
        });
      }

      await tx
        .update(payments)
        .set({
          status: "succeeded",
          paidAt: now,
          ...(params.method ? { method: params.method } : {}),
          externalId: params.externalId ?? payment.externalId,
          metadata: {
            ...(payment.metadata ?? {}),
            tbankStatus: "CONFIRMED",
          },
          updatedAt: now,
        })
        .where(eq(payments.id, payment.id));

      if (payment.kind === "training" && payment.registrationId) {
        const updated = await tx
          .update(registrations)
          .set({ paymentState: "paid", updatedAt: now })
          .where(
            and(
              eq(registrations.id, payment.registrationId),
              eq(registrations.status, "active"),
              eq(registrations.paymentState, "due"),
            ),
          )
          .returning({ sessionId: registrations.trainingSessionId });
        if (!updated[0]) {
          throw new TrainingPaymentRejected("Запись недоступна для оплаты");
        }
        await insertRegistrationEvents(tx, [
          {
            registrationId: payment.registrationId,
            sessionId: updated[0].sessionId,
            kind: "payment_succeeded",
            payload: {
              paymentId: payment.id,
              amountCents: payment.amountCents,
              source: params.source ?? "webhook",
              method: params.method ?? payment.method,
            },
            actorUserId: params.actorUserId ?? null,
          },
        ]);
        const equipment = readTrainingEquipmentMeta(payment.metadata);
        if (equipment.equipmentOrderId) {
          const activated = await tx
            .update(serviceOrders)
            .set({ status: "active", updatedAt: now })
            .where(
              and(
                eq(serviceOrders.id, equipment.equipmentOrderId),
                eq(serviceOrders.status, "pending"),
              ),
            )
            .returning({ trainingSessionId: serviceOrders.trainingSessionId });
          const order = activated[0];
          if (order) {
            rentalSessionId = order.trainingSessionId;
            await insertServiceOrderEvents(tx, [
              {
                orderId: equipment.equipmentOrderId,
                kind: "payment_succeeded",
                payload: {
                  paymentId: payment.id,
                  amountCents: equipment.equipmentCents,
                  source: params.source ?? "webhook",
                  method: params.method ?? payment.method,
                  bundledWithTraining: true,
                },
                actorUserId: params.actorUserId ?? null,
              },
            ]);
          }
        }
        return;
      }

      if (!activateOrderId) return;
      const updated = await tx
        .update(serviceOrders)
        .set({ status: "active", updatedAt: now })
        .where(
          and(
            eq(serviceOrders.id, activateOrderId),
            eq(serviceOrders.status, "pending"),
          ),
        )
        .returning({
          id: serviceOrders.id,
          trainingSessionId: serviceOrders.trainingSessionId,
        });
      const order = updated[0];
      if (!order) return;
      rentalSessionId = order.trainingSessionId;
      await insertServiceOrderEvents(tx, [
        {
          orderId: order.id,
          kind: "payment_succeeded",
          payload: {
            paymentId: payment.id,
            amountCents: payment.amountCents,
            source: params.source ?? "webhook",
            method: params.method ?? payment.method,
          },
          actorUserId: params.actorUserId ?? null,
        },
      ]);
    });
  } catch (error) {
    if (error instanceof ServicePaymentRejected) {
      if (payment.serviceOrderId && params.source === "webhook") {
        const reversed = await reverseOrphanServiceCapture({
          paymentId: payment.id,
          reason: error.message,
          now,
          webhookDeliveryId: params.webhookDeliveryId,
          provider: params.provider,
          webhookPayload: params.webhookPayload,
        });
        if (reversed.ok) {
          return {
            ok: true,
            alreadyProcessed: false,
            paymentId: payment.id,
          };
        }
      }
      return { ok: false, error: error.message };
    }
    if (error instanceof TrainingPaymentRejected) {
      const staffConfirm =
        params.source === "admin_onsite" || params.source === "admin_mock";
      if (!staffConfirm) {
        if (params.externalId && !payment.externalId) {
          await db
            .update(payments)
            .set({
              externalId: params.externalId,
              updatedAt: now,
            })
            .where(eq(payments.id, payment.id));
        }
        const reversed = await reverseOrphanTrainingCapture({
          paymentId: payment.id,
          reason: error.message,
          now,
          webhookDeliveryId: params.webhookDeliveryId,
          provider: params.provider,
          webhookPayload: params.webhookPayload,
        });
        if (reversed.ok) {
          return {
            ok: true,
            alreadyProcessed: false,
            paymentId: payment.id,
          };
        }
        return { ok: false, error: reversed.error };
      }
      return { ok: false, error: error.message };
    }
    throw error;
  }

  if (payment.kind === "training" && payment.registrationId) {
    const regRows = await db
      .select({ sessionId: registrations.trainingSessionId })
      .from(registrations)
      .where(eq(registrations.id, payment.registrationId))
      .limit(1);
    const sessionId = regRows[0]?.sessionId;
    if (sessionId) {
      await publishSessionRegistrationsChanged(sessionId);
    }
    if (rentalSessionId) {
      await applyServiceOrderEffects({ sessionIds: [rentalSessionId] });
    }
    await recordPaymentSuccess(payment, {
      path: `/cabinet/pay/${payment.registrationId}`,
      registrationId: payment.registrationId,
      sessionId,
    });
  } else if (payment.serviceOrderId) {
    await applyServiceOrderEffects({
      sessionIds: rentalSessionId ? [rentalSessionId] : [],
    });
    await recordPaymentSuccess(payment, {
      path: `/cabinet/pay/service/${payment.serviceOrderId}`,
      sessionId: rentalSessionId,
    });
  }

  return { ok: true, alreadyProcessed: false, paymentId: payment.id };
}

async function recordPaymentSuccess(
  payment: { id: string; amountCents: number },
  extra: {
    path: string;
    registrationId?: string;
    sessionId?: string | null;
  },
) {
  try {
    await recordServerEvent({
      name: "payment_success",
      path: extra.path,
      props: {
        paymentId: payment.id,
        ...(extra.registrationId
          ? { registrationId: extra.registrationId }
          : {}),
        sessionId: extra.sessionId ?? undefined,
        amountCents: payment.amountCents,
      },
    });
  } catch {
    // аналитика не должна влиять на приём оплаты
  }
}
