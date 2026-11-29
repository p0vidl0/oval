import type { db } from "@/lib/db/client";
import {
  type serviceOrderEventKindEnum,
  serviceOrderEvents,
} from "@/lib/db/schema";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ServiceOrderEventKind =
  (typeof serviceOrderEventKindEnum.enumValues)[number];

export type ServiceOrderEventInput = {
  orderId: string;
  kind: ServiceOrderEventKind;
  payload?: Record<string, unknown>;
  actorUserId: string | null;
};

/** Пишется в той же транзакции, что и изменение заказа. */
export async function insertServiceOrderEvents(
  tx: Tx,
  events: ServiceOrderEventInput[],
) {
  if (events.length === 0) return;
  await tx.insert(serviceOrderEvents).values(
    events.map((event) => ({
      id: crypto.randomUUID(),
      orderId: event.orderId,
      kind: event.kind,
      payload: event.payload ?? {},
      actorUserId: event.actorUserId,
    })),
  );
}
