import Link from "next/link";
import { PendingSubmitButton } from "@/components/cabinet/pending-submit-button";
import { NlStatus } from "@/components/nl/status";
import {
  cancelServiceOrderForm,
  createRentalOrderForm,
} from "@/lib/cabinet/bike-actions";
import {
  type DescribeServiceOrderInput,
  describeServiceOrder,
} from "@/lib/domain/service-order/describe";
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

type RentalViewOrder = DescribeServiceOrderInput["order"] & {
  id: string;
  amountCents: number;
};

/** Аренда под статусом записи. Без записи компонент не ставят. */
export function BookingRental({
  session,
  now,
  rentalEnabled,
  rentalPriceCents,
  rentalCapacity,
  rental,
  returnTo = "/cabinet",
  className,
}: {
  session: SessionSlice;
  now: Date;
  rentalEnabled: boolean;
  rentalPriceCents: number;
  rentalCapacity: number | null;
  rental:
    | {
        order: RentalViewOrder | null;
        taken: number;
      }
    | undefined;
  returnTo?: string;
  className?: string;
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
      <div className={joinClass("nl-cabinet-rental", className)}>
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
                <input type="hidden" name="return_to" value={returnTo} />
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
    return (
      <div className={className}>
        <NlStatus>Велосипедов клуба не осталось</NlStatus>
      </div>
    );
  }
  return (
    <form
      action={createRentalOrderForm}
      className={joinClass("nl-cabinet-rental", className)}
    >
      <input type="hidden" name="session_id" value={session.id} />
      <input type="hidden" name="return_to" value={returnTo} />
      <PendingSubmitButton
        idle={`Аренда велосипеда · ${formatPriceRub(rentalPriceCents)}`}
        pendingLabel="Создаём…"
        className="nl-button"
      />
    </form>
  );
}

function joinClass(base: string, extra?: string): string {
  return extra ? `${base} ${extra}` : base;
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
