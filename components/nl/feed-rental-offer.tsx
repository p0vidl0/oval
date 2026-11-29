import { BookingRental } from "@/components/cabinet/booking-rental";
import type { FeedLiveRental } from "@/lib/feed/feed-rental";

type SessionSlice = {
  id: string;
  status: "scheduled" | "cancelled";
  startsAt: Date;
  registrationEnabled: boolean;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
};

/** Кнопка аренды на анонсе. Статусы те же, что в кабинете. */
export function FeedRentalOffer({
  session,
  rental,
  returnTo,
}: {
  session: SessionSlice;
  rental: FeedLiveRental;
  returnTo: string;
}) {
  return (
    <BookingRental
      session={session}
      now={new Date()}
      rentalEnabled={rental.enabled}
      rentalPriceCents={rental.priceCents}
      rentalCapacity={rental.capacity}
      rental={{
        taken: rental.taken,
        order: rental.order
          ? {
              id: rental.order.id,
              kind: "rental",
              status: rental.order.status,
              amountCents: rental.order.amountCents,
              periodMonth: null,
              periodEndsAt: null,
              refundedAmountCents: rental.order.refundedAmountCents,
              cancelledBy: rental.order.cancelledBy,
            }
          : null,
      }}
      returnTo={returnTo}
      className="nl-card__rental"
    />
  );
}
