import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { listServiceTariffs } from "@/lib/bike-services/tariffs";
import { db } from "@/lib/db/client";
import { serviceOrders, trainingSessions } from "@/lib/db/schema";
import { user } from "@/lib/db/schema/auth-schema";
import {
  describeServiceOrder,
  type ServiceOrderView,
} from "@/lib/domain/service-order/describe";
import {
  currentClubMonth,
  type StoragePeriodChoice,
  shiftClubMonth,
  storagePeriodOptions,
} from "@/lib/domain/service-order/pricing";
import { countHeldRentalSeats } from "@/lib/domain/service-order/rental-capacity";

type StorageOrderRow = typeof serviceOrders.$inferSelect;

export type UserBikeState = {
  storageEnabled: boolean;
  storageMonthPriceCents: number;
  rentalEnabled: boolean;
  rentalPriceCents: number;
  rentalCapacity: number | null;
  storageOrders: { order: StorageOrderRow; view: ServiceOrderView }[];
  periodChoices: StoragePeriodChoice[];
  /** Следующий месяц один и целиком — диалог периода не нужен. */
  skipPeriodDialog: boolean;
};

/** Состояние блока «Велосипед»: тарифы, заказы хранения и варианты периода. */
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
  const period = storagePeriodOptions({
    now,
    monthPriceCents: tariffs.storage.priceCents,
    orders: orders.map((order) => ({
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
    storageOrders: orders.map((order) => ({
      order,
      view: describeServiceOrder({ order, viewer: "participant", now }),
    })),
    periodChoices: period.choices,
    skipPeriodDialog: period.skipDialog,
  };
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
    })
    .from(serviceOrders)
    .innerJoin(user, eq(user.id, serviceOrders.userId))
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
    })
    .from(serviceOrders)
    .innerJoin(user, eq(user.id, serviceOrders.userId))
    .where(
      and(
        eq(serviceOrders.kind, "rental"),
        inArray(serviceOrders.trainingSessionId, sessionIds),
      ),
    )
    .orderBy(asc(serviceOrders.createdAt));
  return {
    tariff: tariffs.rental,
    sessions: sessions.map((session) => {
      const sessionOrders = orders.filter(
        (row) => row.order.trainingSessionId === session.id,
      );
      return {
        session,
        taken: countHeldRentalSeats(
          sessionOrders.map((row) => row.order),
          now,
        ),
        orders: sessionOrders.map((row) => ({
          ...row,
          view: describeServiceOrder({
            order: row.order,
            session,
            viewer: "staff",
            now,
          }),
        })),
      };
    }),
  };
}
