import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  notInArray,
  or,
} from "drizzle-orm";
import { type PageRequest, paginate } from "@/lib/admin/pagination";
import { db } from "@/lib/db/client";
import {
  payments,
  registrations,
  serviceOrders,
  trainingSessions,
} from "@/lib/db/schema";
import { user } from "@/lib/db/schema/auth-schema";
import {
  describeServiceOrder,
  type ServiceOrderView,
} from "@/lib/domain/service-order/describe";
import {
  currentClubMonth,
  shiftClubMonth,
} from "@/lib/domain/service-order/pricing";
import { listEquipmentOrderIdsLinkedToTrainingPayments } from "@/lib/payments/training-equipment-checkout";

export type MoneyTab = "unpaid" | "refunds";
export type MoneyKind = "all" | "training" | "rental" | "storage";

type Person = { id: string; name: string | null; email: string | null };
type PayMethod = "online" | "cash" | "bank_transfer" | "moved" | null;

export type AdminMoneyRow =
  | {
      kind: "training";
      id: string;
      sortAt: Date;
      amountCents: number;
      currency: string;
      registration: typeof registrations.$inferSelect;
      user: Person;
      session: typeof trainingSessions.$inferSelect;
    }
  | {
      kind: "storage" | "rental";
      id: string;
      sortAt: Date;
      amountCents: number;
      currency: string;
      order: typeof serviceOrders.$inferSelect;
      view: ServiceOrderView;
      user: Person;
      session: typeof trainingSessions.$inferSelect | null;
      paymentMethod: PayMethod;
    };

/** «Ждут оплаты» и «Возвраты» вместе с услугами. Фильтр `kind` режет список. */
export async function listAdminMoney(params: {
  tab: MoneyTab;
  kind: MoneyKind;
  request: PageRequest;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const rows = await loadRows(params.tab, params.kind, now);
  rows.sort(
    (a, b) =>
      b.sortAt.getTime() - a.sortAt.getTime() || a.id.localeCompare(b.id),
  );
  return paginate(
    params.request,
    async () => rows.length,
    async (limit, offset) => rows.slice(offset, offset + limit),
  );
}

async function loadRows(
  tab: MoneyTab,
  kind: MoneyKind,
  now: Date,
): Promise<AdminMoneyRow[]> {
  const want = (value: MoneyKind) => kind === "all" || kind === value;
  const parts: Promise<AdminMoneyRow[]>[] = [];
  if (want("training")) parts.push(loadTrainings(tab));
  if (want("rental")) parts.push(loadRentals(tab, now));
  if (want("storage") && tab === "unpaid") parts.push(loadStorage(now));
  const lists = await Promise.all(parts);
  return lists.flat();
}

async function loadTrainings(tab: MoneyTab): Promise<AdminMoneyRow[]> {
  const where =
    tab === "refunds"
      ? and(
          eq(trainingSessions.status, "cancelled"),
          eq(registrations.status, "active"),
          eq(registrations.paymentState, "paid"),
        )
      : and(
          eq(trainingSessions.status, "scheduled"),
          eq(registrations.status, "active"),
          eq(registrations.paymentState, "due"),
        );
  const rows = await db
    .select({
      registration: registrations,
      user: { id: user.id, name: user.name, email: user.email },
      session: trainingSessions,
      paymentAmount: payments.amountCents,
      paymentCurrency: payments.currency,
    })
    .from(registrations)
    .innerJoin(user, eq(registrations.userId, user.id))
    .innerJoin(
      trainingSessions,
      eq(registrations.trainingSessionId, trainingSessions.id),
    )
    .leftJoin(payments, eq(payments.registrationId, registrations.id))
    .where(
      tab === "unpaid"
        ? and(
            where,
            notInArray(registrations.attendance, ["no_show", "excused"]),
          )
        : where,
    )
    .orderBy(desc(trainingSessions.startsAt), asc(registrations.id));
  return rows.map((row) => ({
    kind: "training" as const,
    id: row.registration.id,
    sortAt: row.session.startsAt,
    amountCents: row.paymentAmount ?? row.session.priceCents,
    currency: row.paymentCurrency ?? row.session.currency,
    registration: row.registration,
    user: row.user,
    session: row.session,
  }));
}

async function loadRentals(tab: MoneyTab, now: Date): Promise<AdminMoneyRow[]> {
  const where =
    tab === "refunds"
      ? and(
          eq(serviceOrders.kind, "rental"),
          eq(serviceOrders.status, "active"),
          eq(trainingSessions.status, "cancelled"),
        )
      : and(
          eq(serviceOrders.kind, "rental"),
          eq(serviceOrders.status, "pending"),
        );
  const rows = await serviceQuery().where(where);
  const bundled = await listEquipmentOrderIdsLinkedToTrainingPayments(
    rows.map((row) => row.order.id),
  );
  return rows
    .filter((row) => !bundled.has(row.order.id))
    .map((row) => serviceRow(row, now));
}

async function loadStorage(now: Date): Promise<AdminMoneyRow[]> {
  const current = currentClubMonth(now);
  const next = shiftClubMonth(current, 1);
  const rows = await serviceQuery().where(
    and(
      eq(serviceOrders.kind, "storage"),
      eq(serviceOrders.status, "pending"),
      inArray(serviceOrders.periodMonth, [current, next]),
      or(
        isNull(serviceOrders.periodEndsAt),
        gte(serviceOrders.periodEndsAt, now),
      ),
    ),
  );
  return rows.map((row) => serviceRow(row, now));
}

function serviceQuery() {
  return db
    .select({
      order: serviceOrders,
      user: { id: user.id, name: user.name, email: user.email },
      session: trainingSessions,
      paymentMethod: payments.method,
    })
    .from(serviceOrders)
    .innerJoin(user, eq(serviceOrders.userId, user.id))
    .leftJoin(
      trainingSessions,
      eq(serviceOrders.trainingSessionId, trainingSessions.id),
    )
    .leftJoin(payments, eq(payments.serviceOrderId, serviceOrders.id));
}

function serviceRow(
  row: {
    order: typeof serviceOrders.$inferSelect;
    user: Person;
    session: typeof trainingSessions.$inferSelect | null;
    paymentMethod: PayMethod;
  },
  now: Date,
): Extract<AdminMoneyRow, { kind: "storage" | "rental" }> {
  const session = row.session;
  return {
    kind: row.order.kind,
    id: row.order.id,
    sortAt:
      session?.startsAt ?? row.order.periodStartsAt ?? row.order.createdAt,
    amountCents: row.order.amountCents,
    currency: row.order.currency,
    order: row.order,
    view: describeServiceOrder({
      order: row.order,
      session: session ? { status: session.status } : null,
      viewer: "staff",
      now,
    }),
    user: row.user,
    session,
    paymentMethod: row.paymentMethod,
  };
}
