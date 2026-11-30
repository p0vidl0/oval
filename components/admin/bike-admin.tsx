"use client";

import { useActionState, useState } from "react";
import {
  AdminDialog,
  MarkPaidMethodButtons,
} from "@/components/admin/admin-dialog";
import { ConfirmSubmitButton } from "@/components/admin/confirm-submit-button";
import { UserPicker } from "@/components/admin/user-picker";
import {
  type AdminFormState,
  acceptStoragePaymentForm,
  searchUsersForBikesAction,
  updateBikeTariffForm,
} from "@/lib/admin/service-order-actions";
import type { AdminUserListRow } from "@/lib/admin/user-queries";
import {
  daysInMonth,
  isValidStartDay,
  monthNominativeTitle,
  storagePrice,
} from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";

const INITIAL: AdminFormState = { status: "idle" };

const ACCEPT_STORAGE_PAYMENT_LABEL = "Принять оплату хранения";

export function BikeTariffForms({
  storageEnabled,
  storagePriceCents,
  rentalEnabled,
  rentalPriceCents,
}: {
  storageEnabled: boolean;
  storagePriceCents: number;
  rentalEnabled: boolean;
  rentalPriceCents: number;
  rentalCapacity?: number | null;
}) {
  return (
    <div className="nl-admin-bikes-tariffs">
      <p className="body-sm">
        Хранение — {formatPriceRub(storagePriceCents)} за месяц. Аренда —{" "}
        {formatPriceRub(rentalPriceCents)} за тренировку.
      </p>
      <p className="caption" style={{ color: "var(--ink-muted)" }}>
        задаются в настройках сервера (`BIKE_STORAGE_PRICE_RUB`,
        `BIKE_RENTAL_PRICE_RUB`)
      </p>
      <TariffToggle kind="storage" enabled={storageEnabled} />
      <TariffToggle kind="rental" enabled={rentalEnabled} />
    </div>
  );
}

function TariffToggle({
  kind,
  enabled,
}: {
  kind: "storage" | "rental";
  enabled: boolean;
}) {
  const [state, action, pending] = useActionState(
    updateBikeTariffForm,
    INITIAL,
  );
  const service = kind === "storage" ? "хранение" : "аренду";
  const toggleLabel = enabled ? "Выключить" : "Включить";
  const confirmMessage = enabled
    ? `Выключить ${service}? Новые заказы оформлять нельзя.`
    : `Включить ${service}?`;
  const buttonLabel = pending
    ? "Сохраняем…"
    : state.status === "saved"
      ? "Сохранено"
      : toggleLabel;
  return (
    <form
      action={action}
      className={`nl-field${kind === "rental" ? " nl-admin-bikes-tariffs__rental" : ""}`}
    >
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="enabled" value={enabled ? "0" : "1"} />
      <p className="caption" style={{ color: "var(--ink-muted)" }}>
        {kind === "storage" ? "Хранение" : "Аренда"} —{" "}
        {enabled ? "включено" : "выключено"}
      </p>
      {state.status === "error" ? (
        <p className="caption" role="alert" style={{ color: "var(--cancel)" }}>
          {state.message}
        </p>
      ) : null}
      <div className="nl-admin-bikes-toggle">
        <ConfirmSubmitButton
          label={buttonLabel}
          pendingLabel="Сохраняем…"
          confirmMessage={confirmMessage}
          className={`nl-button nl-button--primary nl-admin-bikes-toggle__button${pending ? " nl-button--pending" : ""}`}
        />
        <span
          className="nl-button nl-button--primary nl-admin-bikes-toggle__sizer"
          aria-hidden="true"
        >
          {ACCEPT_STORAGE_PAYMENT_LABEL}
        </span>
      </div>
    </form>
  );
}

export function AcceptStoragePaymentDialog({
  months,
  monthPriceCents,
  returnTo,
}: {
  months: { value: string; label: string }[];
  monthPriceCents: number;
  returnTo: string;
}) {
  return (
    <AdminDialog
      title={ACCEPT_STORAGE_PAYMENT_LABEL}
      triggerLabel={ACCEPT_STORAGE_PAYMENT_LABEL}
      triggerClassName="nl-button nl-button--primary"
    >
      {(close) => (
        <AcceptStorageForm
          months={months}
          monthPriceCents={monthPriceCents}
          returnTo={returnTo}
          onClose={close}
        />
      )}
    </AdminDialog>
  );
}

function AcceptStorageForm({
  months,
  monthPriceCents,
  returnTo,
  onClose,
}: {
  months: { value: string; label: string }[];
  monthPriceCents: number;
  returnTo: string;
  onClose: () => void;
}) {
  const [person, setPerson] = useState<AdminUserListRow | null>(null);
  const [month, setMonth] = useState(months[0]?.value ?? "");
  const [startDay, setStartDay] = useState(1);
  const nextMonth = months[1]?.value;
  const day = month === nextMonth ? 1 : startDay;
  const amount =
    month && isValidStartDay(month, day)
      ? storagePrice({ monthPriceCents, month, startDay: day })
      : null;
  const last = month ? daysInMonth(month) : 1;

  return (
    <form action={acceptStoragePaymentForm} className="nl-dialog__body">
      <input type="hidden" name="return_to" value={returnTo} />
      <input type="hidden" name="user_id" value={person?.id ?? ""} />
      <input type="hidden" name="month" value={month} />
      <input type="hidden" name="start_day" value={String(day)} />
      <UserPicker
        label="Участник"
        search={searchUsersForBikesAction}
        value={person}
        onChange={setPerson}
      />
      <label className="nl-label">
        Месяц
        <select
          className="nl-input"
          value={month}
          onChange={(event) => setMonth(event.target.value)}
        >
          {months.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      {month !== nextMonth ? (
        <label className="nl-label">
          С числа
          <select
            className="nl-input"
            value={day}
            onChange={(event) => setStartDay(Number(event.target.value))}
          >
            {Array.from({ length: last }, (_, index) => index + 1).map(
              (value) => (
                <option key={value} value={value}>
                  {value === 1 ? "с 1-го" : value}
                </option>
              ),
            )}
          </select>
        </label>
      ) : (
        <p className="caption nl-dialog__note">
          Следующий месяц — целиком, с 1-го.
        </p>
      )}
      <p className="nl-mark-paid__amount">
        {amount !== null ? formatPriceRub(amount) : "—"}
      </p>
      <MarkPaidMethodButtons />
      <button
        type="button"
        className="nl-button nl-button--text nl-button--sm"
        onClick={onClose}
      >
        Отмена
      </button>
    </form>
  );
}

export function monthTabLabel(month: string): string {
  return monthNominativeTitle(month);
}
