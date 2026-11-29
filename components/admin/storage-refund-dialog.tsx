"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { AdminDialog } from "@/components/admin/admin-dialog";
import {
  type AdminFormState,
  refundServiceOrderForm,
} from "@/lib/admin/service-order-actions";
import { formatClubDayRange } from "@/lib/domain/service-order/copy";
import {
  clubDayKey,
  storageRefundAmount,
} from "@/lib/domain/service-order/pricing";
import { formatDateInput, formatPriceRub } from "@/lib/format/datetime";

const INITIAL: AdminFormState = { status: "idle" };

type Props = {
  orderId: string;
  amountCents: number;
  periodStartsAt: string;
  periodEndsAt: string;
  /** Наличные и перевод тренер возвращает сам. */
  onsite: boolean;
  returnTo: string;
};

/** Диалог «Возврат хранения»: полный или до выбранного дня. */
export function StorageRefundDialog(props: Props) {
  return (
    <AdminDialog
      title="Возврат хранения"
      triggerLabel="Возврат…"
      triggerClassName=""
      triggerRole="menuitem"
    >
      {(close) => <StorageRefundForm {...props} onClose={close} />}
    </AdminDialog>
  );
}

function StorageRefundForm({
  orderId,
  amountCents,
  periodStartsAt,
  periodEndsAt,
  onsite,
  returnTo,
  onClose,
}: Props & { onClose: () => void }) {
  const starts = new Date(periodStartsAt);
  const ends = new Date(periodEndsAt);
  const min = formatDateInput(starts);
  const max = dayBefore(clubDayKey(ends));
  const today = formatDateInput(new Date());
  const [mode, setMode] = useState<"full" | "partial">("full");
  const [lastDay, setLastDay] = useState(
    today >= min && today <= max ? today : min,
  );
  const [state, action] = useActionState(refundServiceOrderForm, INITIAL);
  const partial = refundPreview(amountCents, starts, ends, lastDay);
  const fullPrice = formatPriceRub(amountCents);
  const submit =
    mode === "full"
      ? `Вернуть ${fullPrice}`
      : partial
        ? `Вернуть ${formatPriceRub(partial.amountCents)}`
        : "Вернуть";

  return (
    <form action={action} className="nl-dialog__body">
      <input type="hidden" name="order_id" value={orderId} />
      <input type="hidden" name="return_to" value={returnTo} />
      <input type="hidden" name="mode" value={mode} />
      <label className="nl-bike-choices__item">
        <input
          type="radio"
          checked={mode === "full"}
          onChange={() => setMode("full")}
        />
        Полный · {fullPrice}
      </label>
      <label className="nl-bike-choices__item">
        <input
          type="radio"
          checked={mode === "partial"}
          onChange={() => setMode("partial")}
        />
        Частичный, хранение до
        <input
          type="date"
          name="last_day"
          className="nl-input"
          min={min}
          max={max}
          value={lastDay}
          onChange={(event) => {
            setLastDay(event.target.value);
            setMode("partial");
          }}
          required={mode === "partial"}
        />
      </label>
      <p className="caption nl-dialog__note">
        {mode === "partial" && partial
          ? `Вернуть ${formatPriceRub(partial.amountCents)} за ${partial.range}`
          : `Вернуть ${fullPrice}`}
      </p>
      {onsite ? (
        <p className="caption nl-dialog__note">
          Деньги верните участнику сами.
        </p>
      ) : null}
      {state.status === "error" ? (
        <p className="caption" role="alert" style={{ color: "var(--cancel)" }}>
          {state.message}
        </p>
      ) : null}
      <div className="nl-dialog__actions">
        <button
          type="button"
          className="nl-button nl-button--text nl-button--sm"
          onClick={onClose}
        >
          Отмена
        </button>
        <RefundSubmit
          label={submit}
          disabled={mode === "partial" && !partial}
        />
      </div>
    </form>
  );
}

function RefundSubmit({
  label,
  disabled,
}: {
  label: string;
  disabled: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={`nl-button nl-button--primary nl-button--sm${pending ? " nl-button--pending" : ""}`}
      disabled={pending || disabled}
      aria-busy={pending}
    >
      {pending ? "Возвращаем…" : label}
    </button>
  );
}

function refundPreview(
  amountCents: number,
  periodStartsAt: Date,
  periodEndsAt: Date,
  lastDay: string,
) {
  const amount = storageRefundAmount({
    order: { amountCents, periodStartsAt, periodEndsAt },
    lastDay,
  });
  if (amount == null || amount <= 0) return null;
  const from = new Date(Date.parse(`${lastDay}T00:00:00+06:00`) + 86_400_000);
  return { amountCents: amount, range: formatClubDayRange(from, periodEndsAt) };
}

function dayBefore(dayKey: string): string {
  return clubDayKey(
    new Date(Date.parse(`${dayKey}T00:00:00+06:00`) - 86_400_000),
  );
}
