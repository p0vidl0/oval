import Link from "next/link";
import { PendingSubmitButton } from "@/components/cabinet/pending-submit-button";
import { StoragePeriodDialog } from "@/components/cabinet/storage-period-dialog";
import { NlStatus } from "@/components/nl/status";
import type { UserBikeState } from "@/lib/bike-services/queries";
import {
  cancelServiceOrderForm,
  createStorageOrderForm,
} from "@/lib/cabinet/bike-actions";
import { storagePayCallToAction } from "@/lib/domain/service-order/copy";

export function BikeServicesPanel({ bike }: { bike: UserBikeState }) {
  const showStorage = bike.storageEnabled || bike.storageOrders.length > 0;
  if (!showStorage) return null;
  const call = storagePayCallToAction({
    enabled: bike.storageEnabled,
    choices: bike.periodChoices,
    skipDialog: bike.skipPeriodDialog,
    orders: bike.storageOrders.map((row) => ({
      periodMonth: row.order.periodMonth ?? "",
    })),
  });
  return (
    <section
      id="bike"
      className="nl-cabinet-section"
      data-testid="cabinet-bike"
    >
      <h2 className="nl-display nl-cabinet-section__title">Велосипед</h2>
      {bike.storageOrders.length === 0 ? (
        <p className="nl-cabinet-empty">Велосипед на треке не хранится</p>
      ) : (
        <div className="nl-cabinet-panel">
          <ul className="nl-cabinet-bike__rows">
            {bike.storageOrders.map(({ order, view }) => (
              <li key={order.id} className="nl-cabinet-bike__row">
                <NlStatus
                  variant={view.variant}
                  paid={view.variant === "default"}
                >
                  {view.label}
                </NlStatus>
                {view.actions.payOnline || view.actions.cancel ? (
                  <div className="nl-cabinet-bike__actions">
                    {view.actions.payOnline ? (
                      <Link
                        href={`/cabinet/pay/service/${order.id}`}
                        className="nl-button nl-button--primary nl-button--sm"
                      >
                        Оплатить
                      </Link>
                    ) : null}
                    {view.actions.cancel ? (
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
              </li>
            ))}
          </ul>
        </div>
      )}
      {call.mode === "direct" ? (
        <form action={createStorageOrderForm}>
          <input type="hidden" name="month" value={call.month} />
          <input type="hidden" name="start_day" value="1" />
          <PendingSubmitButton idle={call.label} pendingLabel="Создаём…" />
        </form>
      ) : null}
      {call.mode === "dialog" ? (
        <StoragePeriodDialog
          choices={bike.periodChoices}
          monthPriceCents={bike.storageMonthPriceCents}
          triggerLabel={call.label}
        />
      ) : null}
    </section>
  );
}
