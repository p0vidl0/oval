import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { listServiceTariffs } from "@/lib/bike-services/tariffs";
import { db } from "@/lib/db/client";
import { payments, serviceOrders, trainingSessions } from "@/lib/db/schema";
import { user } from "@/lib/db/schema/auth-schema";
import {
  type StorageReminderOrder,
  storageFeedReminder,
} from "@/lib/domain/service-order/copy";
import {
  describeServiceOrder,
  type ServiceOrderView,
  withoutServiceOrderActions,
} from "@/lib/domain/service-order/describe";
import {
  currentClubMonth,
  isPendingStorageLapsed,
  type StoragePeriodChoice,
  shiftClubMonth,
  storagePeriodOptions,
} from "@/lib/domain/service-order/pricing";
import { countHeldRentalSeats } from "@/lib/domain/service-order/rental-capacity";
import {
  listEquipmentOrderIdsLinkedToTrainingPayments,
  loadRentalSeatHoldContext,
  trainingPaymentMethodsForEquipmentOrders,
} from "@/lib/payments/training-equipment-checkout";

type ServiceOrderRow = typeof serviceOrders.$inferSelect;

export type UserSessionRental = {
  /** Незакрытый заказ или последний возврат. Отменённый без оплаты не показываем. */
  order: ServiceOrderRow | null;
  /** Сколько мест держат pending и active по этой тренировке. */
  taken: number;
};

export type UserBikeState = {
  storageEnabled: boolean;
  storageMonthPriceCents: number;
  rentalEnabled: boolean;
  rentalPriceCents: number;
  rentalCapacity: number | null;
  storageOrders: { order: ServiceOrderRow; view: ServiceOrderView }[];
  periodChoices: StoragePeriodChoice[];
  /** Следующий месяц один и целиком — диалог периода не нужен. */
  skipPeriodDialog: boolean;
};

/** Состояние блока «Хранение» в кабинете: тарифы, заказы и варианты периода. */
export async function getUserBikeState(
  userId: string,
  now = new Date(),
): Promise<UserBikeState> {
  const tariffs = await listServiceTariffs();
  const months = [
    currentClubMonth(now),
    shiftClubMonth(currentClubMonth(now), 1),
  ];
  const orders = await db
    .select()
    .from(serviceOrders)
    .where(
      and(
        eq(serviceOrders.userId, userId),
        eq(serviceOrders.kind, "storage"),
        inArray(serviceOrders.periodMonth, months),
        inArray(serviceOrders.status, ["pending", "active"]),
      ),
    )
    .orderBy(asc(serviceOrders.periodMonth));
  const openStorage = orders.filter(
    (order) =>
      !isPendingStorageLapsed(
        {
          kind: "storage",
          status: order.status,
          periodEndsAt: order.periodEndsAt,
        },
        now,
      ),
  );
  const period = storagePeriodOptions({
    now,
    monthPriceCents: tariffs.storage.priceCents,
    orders: openStorage.map((order) => ({
      periodMonth: order.periodMonth ?? "",
      status: order.status,
      periodEndsAt: order.periodEndsAt,
    })),
  });
  return {
    storageEnabled: tariffs.storage.enabled,
    storageMonthPriceCents: tariffs.storage.priceCents,
    rentalEnabled: tariffs.rental.enabled,
    rentalPriceCents: tariffs.rental.priceCents,
    rentalCapacity: tariffs.rental.rentalCapacity,
    storageOrders: openStorage.map((order) => ({
      order,
      view: describeServiceOrder({ order, viewer: "participant", now }),
    })),
    periodChoices: period.choices,
    skipPeriodDialog: period.skipDialog,
  };
}

/** Незакрытые аренды одной тренировки, по участнику. */
export async function listOpenRentalsByUser(sessionId: string) {
  const rows = await db
    .select()
    .from(serviceOrders)
    .where(
      and(
        eq(serviceOrders.kind, "rental"),
        eq(serviceOrders.trainingSessionId, sessionId),
        inArray(serviceOrders.status, ["pending", "active"]),
      ),
    );
  return new Map(rows.map((order) => [order.userId, order]));
}

/** Месяцы, по которым уже есть заказы хранения, новые сверху. */
export async function listStorageMonths(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ month: serviceOrders.periodMonth })
    .from(serviceOrders)
    .where(eq(serviceOrders.kind, "storage"));
  return rows
    .flatMap((row) => (row.month ? [row.month] : []))
    .sort((a, b) => b.localeCompare(a));
}

/** Плашка «хранить дальше» для ленты. Нет истории оплаты — нет плашки. */
export async function getStorageFeedReminder(userId: string, now = new Date()) {
  const current = currentClubMonth(now);
  const months = [
    shiftClubMonth(current, -1),
    current,
    shiftClubMonth(current, 1),
  ];
  const orders = await db
    .select({
      periodMonth: serviceOrders.periodMonth,
      status: serviceOrders.status,
      periodEndsAt: serviceOrders.periodEndsAt,
    })
    .from(serviceOrders)
    .where(
      and(
        eq(serviceOrders.userId, userId),
        eq(serviceOrders.kind, "storage"),
        inArray(serviceOrders.periodMonth, months),
        inArray(serviceOrders.status, ["pending", "active"]),
      ),
    );
  const snapshots: StorageReminderOrder[] = orders.flatMap((order) =>
    order.periodMonth
      ? [
          {
            periodMonth: order.periodMonth,
            status: order.status,
            periodEndsAt: order.periodEndsAt,
          },
        ]
      : [],
  );
  return storageFeedReminder({ now, orders: snapshots });
}

/**
 * Аренды участника по тренировкам его записей и занятость мест.
 * Один запрос на заказы участника и один на открытые заказы всех.
 */
export async function listUserRentalsBySession(
  userId: string,
  sessionIds: string[],
  now = new Date(),
): Promise<Map<string, UserSessionRental>> {
  const ids = [...new Set(sessionIds)];
  const map = new Map<string, UserSessionRental>();
  if (ids.length === 0) return map;

  const [userOrders, openOrders] = await Promise.all([
    db
      .select()
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.userId, userId),
          eq(serviceOrders.kind, "rental"),
          inArray(serviceOrders.trainingSessionId, ids),
        ),
      ),
    db
      .select({
        id: serviceOrders.id,
        trainingSessionId: serviceOrders.trainingSessionId,
        status: serviceOrders.status,
        createdAt: serviceOrders.createdAt,
      })
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.kind, "rental"),
          inArray(serviceOrders.trainingSessionId, ids),
          inArray(serviceOrders.status, ["pending", "active"]),
        ),
      ),
  ]);

  const userBySession = new Map<string, ServiceOrderRow[]>();
  for (const order of userOrders) {
    if (!order.trainingSessionId) continue;
    const list = userBySession.get(order.trainingSessionId) ?? [];
    list.push(order);
    userBySession.set(order.trainingSessionId, list);
  }
  const openBySession = new Map<
    string,
    { id: string; status: "pending" | "active"; createdAt: Date }[]
  >();
  for (const order of openOrders) {
    if (!order.trainingSessionId) continue;
    if (order.status !== "pending" && order.status !== "active") continue;
    const list = openBySession.get(order.trainingSessionId) ?? [];
    list.push({
      id: order.id,
      status: order.status,
      createdAt: order.createdAt,
    });
    openBySession.set(order.trainingSessionId, list);
  }

  for (const id of ids) {
    const seatCtx = await loadRentalSeatHoldContext(id);
    map.set(id, {
      order: pickUserRental(userBySession.get(id) ?? []),
      taken: countHeldRentalSeats(openBySession.get(id) ?? [], now, seatCtx),
    });
  }
  return map;
}

function pickUserRental(orders: ServiceOrderRow[]): ServiceOrderRow | null {
  const open = orders.find(
    (order) => order.status === "pending" || order.status === "active",
  );
  if (open) return open;
  return (
    orders
      .filter((order) => order.status === "refunded")
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
  );
}

export async function listStorageOrdersForMonth(
  month: string,
  now = new Date(),
) {
  const rows = await db
    .select({
      order: serviceOrders,
      userName: user.name,
      userEmail: user.email,
      paymentMethod: payments.method,
    })
    .from(serviceOrders)
    .innerJoin(user, eq(user.id, serviceOrders.userId))
    .leftJoin(payments, eq(payments.serviceOrderId, serviceOrders.id))
    .where(
      and(
        eq(serviceOrders.kind, "storage"),
        eq(serviceOrders.periodMonth, month),
      ),
    )
    .orderBy(asc(serviceOrders.createdAt));
  return rows.map((row) => ({
    ...row,
    view: describeServiceOrder({
      order: row.order,
      viewer: "staff",
      now,
    }),
  }));
}

/** Ближайшие тренировки со счётчиком аренды и списком заказов. */
export async function listUpcomingRentals(now = new Date()) {
  const tariffs = await listServiceTariffs();
  const sessions = await db
    .select()
    .from(trainingSessions)
    .where(
      and(
        eq(trainingSessions.status, "scheduled"),
        gte(trainingSessions.startsAt, now),
      ),
    )
    .orderBy(asc(trainingSessions.startsAt))
    .limit(30);
  if (sessions.length === 0) {
    return { tariff: tariffs.rental, sessions: [] };
  }
  const sessionIds = sessions.map((session) => session.id);
  const orders = await db
    .select({
      order: serviceOrders,
      userName: user.name,
      userEmail: user.email,
      paymentMethod: payments.method,
    })
    .from(serviceOrders)
    .innerJoin(user, eq(user.id, serviceOrders.userId))
    .leftJoin(payments, eq(payments.serviceOrderId, serviceOrders.id))
    .where(
      and(
        eq(serviceOrders.kind, "rental"),
        inArray(serviceOrders.trainingSessionId, sessionIds),
      ),
    )
    .orderBy(asc(serviceOrders.createdAt));
  const orderIds = orders.map((row) => row.order.id);
  const [bundledIds, bundledMethods] = await Promise.all([
    listEquipmentOrderIdsLinkedToTrainingPayments(orderIds),
    trainingPaymentMethodsForEquipmentOrders(orderIds),
  ]);
  return {
    tariff: tariffs.rental,
    sessions: await Promise.all(
      sessions.map(async (session) => {
        const sessionOrders = orders.filter(
          (row) => row.order.trainingSessionId === session.id,
        );
        const seatCtx = await loadRentalSeatHoldContext(session.id);
        return {
          session,
          taken: countHeldRentalSeats(
            sessionOrders.map((row) => row.order),
            now,
            seatCtx,
          ),
          orders: sessionOrders.map((row) => {
            const view = describeServiceOrder({
              order: row.order,
              session,
              viewer: "staff",
              now,
            });
            const bundled = bundledIds.has(row.order.id);
            return {
              ...row,
              paymentMethod:
                row.paymentMethod ?? bundledMethods.get(row.order.id) ?? null,
              view: bundled ? withoutServiceOrderActions(view) : view,
            };
          }),
        };
      }),
    ),
  };
}
