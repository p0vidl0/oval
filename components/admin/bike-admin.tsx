"use client";

import { useActionState, useState } from "react";
import {
  AdminDialog,
  MarkPaidMethodButtons,
} from "@/components/admin/admin-dialog";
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

export function BikeTariffForms({
  storageEnabled,
  storagePriceCents,
  rentalEnabled,
  rentalPriceCents,
  rentalCapacity,
}: {
  storageEnabled: boolean;
  storagePriceCents: number;
  rentalEnabled: boolean;
  rentalPriceCents: number;
  rentalCapacity: number | null;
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
      <TariffForm kind="storage" enabled={storageEnabled} capacity={null} />
      <TariffForm
        kind="rental"
        enabled={rentalEnabled}
        capacity={rentalCapacity}
      />
    </div>
  );
}

function TariffForm({
  kind,
  enabled,
  capacity,
}: {
  kind: "storage" | "rental";
  enabled: boolean;
  capacity: number | null;
}) {
  const [state, action, pending] = useActionState(
    updateBikeTariffForm,
    INITIAL,
  );
  const phase = pending
    ? "pending"
    : state.status === "saved"
      ? "saved"
      : "idle";
  return (
    <form action={action} className="nl-field">
      <input type="hidden" name="kind" value={kind} />
      <label className="nl-label">
        <input
          type="checkbox"
          name="enabled"
          value="1"
          defaultChecked={enabled}
        />{" "}
        {kind === "storage" ? "Хранение включено" : "Аренда включена"}
      </label>
      {kind === "rental" ? (
        <label className="nl-label">
          Мест на тренировку
          <input
            className="nl-input"
            name="rental_capacity"
            type="number"
            min={0}
            defaultValue={capacity ?? ""}
            placeholder="без лимита"
          />
        </label>
      ) : null}
      {state.status === "error" ? (
        <p className="caption" role="alert" style={{ color: "var(--cancel)" }}>
          {state.message}
        </p>
      ) : null}
      <button
        type="submit"
        className={`nl-button nl-button--primary${pending ? " nl-button--pending" : ""}`}
        disabled={pending}
        aria-busy={pending}
      >
        {phase === "pending"
          ? "Сохраняем…"
          : phase === "saved"
            ? "Сохранено"
            : "Сохранить"}
      </button>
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
      title="Принять оплату хранения"
      triggerLabel="Принять оплату хранения"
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
      <label className="nl-label">
        Как узнать велосипед
        <input className="nl-input" name="bike_note" maxLength={200} />
      </label>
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
