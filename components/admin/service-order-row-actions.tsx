"use client";

import {
  AdminDialog,
  MarkPaidMethodButtons,
} from "@/components/admin/admin-dialog";
import { AdminMenu } from "@/components/admin/admin-menu";
import { StorageRefundDialog } from "@/components/admin/storage-refund-dialog";
import {
  cancelServiceOrderAdminForm,
  markServiceOrderPaidForm,
  refundRentalOrderForm,
} from "@/lib/admin/service-order-actions";
import type { ServiceOrderActions } from "@/lib/domain/service-order/describe";
import { formatPriceRub } from "@/lib/format/datetime";

type Props = {
  orderId: string;
  kind: "storage" | "rental";
  actions: ServiceOrderActions;
  amountCents: number;
  participantName?: string;
  returnTo: string;
  periodStartsAt?: string | null;
  periodEndsAt?: string | null;
  onsiteRefund?: boolean;
};

const CANCEL_CONFIRM = "Отменить неоплаченный заказ?";

/** Действия заказа услуги: «Оплачено», возврат, отмена. Без переноса. */
export function AdminServiceOrderRowActions({
  orderId,
  kind,
  actions,
  amountCents,
  participantName,
  returnTo,
  periodStartsAt,
  periodEndsAt,
  onsiteRefund,
}: Props) {
  const menu = [];
  if (actions.refund && kind === "rental") {
    menu.push(
      <form key="refund" action={refundRentalOrderForm}>
        <input type="hidden" name="order_id" value={orderId} />
        <input type="hidden" name="return_to" value={returnTo} />
        <input type="hidden" name="mode" value="full" />
        <button
          type="submit"
          role="menuitem"
          onClick={(event) => {
            if (!confirm("Оформить полный возврат аренды?")) {
              event.preventDefault();
            }
          }}
        >
          Возврат
        </button>
      </form>,
    );
  }
  if (actions.refund && kind === "storage" && periodStartsAt && periodEndsAt) {
    menu.push(
      <StorageRefundDialog
        key="refund"
        orderId={orderId}
        amountCents={amountCents}
        periodStartsAt={periodStartsAt}
        periodEndsAt={periodEndsAt}
        onsite={Boolean(onsiteRefund)}
        returnTo={returnTo}
      />,
    );
  }
  if (actions.cancel) {
    menu.push(
      <form
        key="cancel"
        action={cancelServiceOrderAdminForm}
        onSubmit={(event) => {
          if (!confirm(CANCEL_CONFIRM)) event.preventDefault();
        }}
      >
        <input type="hidden" name="order_id" value={orderId} />
        <input type="hidden" name="return_to" value={returnTo} />
        <button
          type="submit"
          role="menuitem"
          className="nl-admin-menu__item--danger"
        >
          Отменить заказ
        </button>
      </form>,
    );
  }

  if (!actions.markPaid && menu.length === 0) return null;
  return (
    <div className="nl-admin-reg-actions">
      {actions.markPaid ? (
        <AdminDialog
          title="Отметить оплату"
          triggerLabel="Оплачено"
          triggerClassName="nl-button nl-button--primary nl-button--sm nl-admin-reg-actions__primary"
        >
          {(close) => (
            <form action={markServiceOrderPaidForm} className="nl-dialog__body">
              <input type="hidden" name="order_id" value={orderId} />
              <input type="hidden" name="return_to" value={returnTo} />
              <p className="nl-mark-paid__amount">
                {formatPriceRub(amountCents)}
                {participantName ? ` — ${participantName}` : ""}
              </p>
              <MarkPaidMethodButtons />
              <button
                type="button"
                className="nl-button nl-button--text nl-button--sm"
                onClick={close}
              >
                Отмена
              </button>
            </form>
          )}
        </AdminDialog>
      ) : null}
      {menu.length > 0 ? (
        <AdminMenu label="Действия с заказом">{menu}</AdminMenu>
      ) : null}
    </div>
  );
}
