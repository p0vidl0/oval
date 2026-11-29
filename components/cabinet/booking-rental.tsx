import Link from "next/link";
import { PendingSubmitButton } from "@/components/cabinet/pending-submit-button";
import { NlStatus } from "@/components/nl/status";
import type { UserSessionRental } from "@/lib/bike-services/queries";
import {
  cancelServiceOrderForm,
  createRentalOrderForm,
} from "@/lib/cabinet/bike-actions";
import { describeServiceOrder } from "@/lib/domain/service-order/describe";
import { formatPriceRub } from "@/lib/format/datetime";
import { isRegistrationOpen } from "@/lib/training/registration-rules";

type SessionSlice = {
  id: string;
  status: "scheduled" | "cancelled";
  startsAt: Date;
  registrationEnabled: boolean;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
};

/** Аренда под статусом записи. Без записи компонент не ставят. */
export function BookingRental({
  session,
  now,
  rentalEnabled,
  rentalPriceCents,
  rentalCapacity,
  rental,
}: {
  session: SessionSlice;
  now: Date;
  rentalEnabled: boolean;
  rentalPriceCents: number;
  rentalCapacity: number | null;
  rental: UserSessionRental | undefined;
}) {
  const order = rental?.order ?? null;
  const view = order
    ? describeServiceOrder({
        order,
        session: { status: session.status },
        viewer: "participant",
        now,
      })
    : null;
  if (view && view.variant !== "cancelled") {
    const price = formatPriceRub(order?.amountCents ?? rentalPriceCents);
    return (
      <div className="nl-cabinet-rental">
        <NlStatus variant={view.variant} paid={view.variant === "default"}>
          {view.label}
        </NlStatus>
        {view.actions.payOnline || view.actions.cancel ? (
          <div className="nl-cabinet-rental__actions">
            {view.actions.payOnline && order ? (
              <Link
                href={`/cabinet/pay/service/${order.id}`}
                className="nl-button nl-button--primary nl-button--sm"
              >
                Оплатить {price}
              </Link>
            ) : null}
            {view.actions.cancel && order ? (
              <form action={cancelServiceOrderForm}>
                <input type="hidden" name="order_id" value={order.id} />
                <PendingSubmitButton
                  idle="Отменить"
                  pendingLabel="Отменяем…"
                  className="nl-button nl-button--sm"
                />
              </form>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (!rentalEnabled || !rentalWindowOpen(session, now)) return null;
  const taken = rental?.taken ?? 0;
  if (rentalCapacity !== null && taken >= rentalCapacity) {
    return <NlStatus>Велосипедов клуба не осталось</NlStatus>;
  }
  return (
    <form action={createRentalOrderForm} className="nl-cabinet-rental">
      <input type="hidden" name="session_id" value={session.id} />
      <PendingSubmitButton
        idle={`Велосипед клуба · ${formatPriceRub(rentalPriceCents)}`}
        pendingLabel="Создаём…"
        className="nl-button"
      />
    </form>
  );
}

function rentalWindowOpen(session: SessionSlice, now: Date): boolean {
  return isRegistrationOpen({
    now,
    sessionStatus: session.status,
    startsAt: session.startsAt,
    registrationEnabled: session.registrationEnabled,
    registrationOpensAt: session.registrationOpensAt,
    registrationClosesAt: session.registrationClosesAt,
    activeCount: 0,
    capacity: null,
    userHasActiveRegistration: false,
  }).open;
}
