import {
  listUserRentalsBySession,
  type UserSessionRental,
} from "@/lib/bike-services/queries";
import { listServiceTariffs } from "@/lib/bike-services/tariffs";
import { getUserSettings } from "@/lib/user-settings/queries";

export type FeedLiveRentalOrder = {
  id: string;
  status: "pending" | "active" | "cancelled" | "refunded";
  amountCents: number;
  refundedAmountCents: number;
  cancelledBy:
    | "user"
    | "admin"
    | "session_cancelled"
    | "registration_cancelled"
    | null;
};

/** Снимок аренды на карточке анонса. `null` — кнопку не показываем. */
export type FeedLiveRental = {
  enabled: boolean;
  priceCents: number;
  capacity: number | null;
  taken: number;
  order: FeedLiveRentalOrder | null;
};

export function presentFeedRental(
  tariff: { enabled: boolean; priceCents: number; capacity: number | null },
  state: UserSessionRental | undefined,
  bikeRentalOfferEnabled = true,
): FeedLiveRental | null {
  const order = state?.order ?? null;
  const actionable = order?.status === "pending" || order?.status === "active";
  const offerOn = tariff.enabled && bikeRentalOfferEnabled;
  if (!offerOn && !actionable) return null;
  return {
    enabled: offerOn,
    priceCents: tariff.priceCents,
    capacity: tariff.capacity,
    taken: state?.taken ?? 0,
    order: order
      ? {
          id: order.id,
          status: order.status,
          amountCents: order.amountCents,
          refundedAmountCents: order.refundedAmountCents,
          cancelledBy: order.cancelledBy,
        }
      : null,
  };
}

/** Тариф и заказы участника по анонсам одним заходом. */
export async function loadRentalSnapshots(
  userId: string,
  sessionIds: string[],
): Promise<Map<string, FeedLiveRental | null>> {
  const ids = [...new Set(sessionIds)];
  const map = new Map<string, FeedLiveRental | null>();
  if (ids.length === 0) return map;
  const [tariffs, states, settings] = await Promise.all([
    listServiceTariffs(),
    listUserRentalsBySession(userId, ids),
    getUserSettings(userId),
  ]);
  for (const id of ids) {
    map.set(
      id,
      presentFeedRental(
        {
          enabled: tariffs.rental.enabled,
          priceCents: tariffs.rental.priceCents,
          capacity: tariffs.rental.rentalCapacity,
        },
        states.get(id),
        settings.bikeRentalOfferEnabled,
      ),
    );
  }
  return map;
}
