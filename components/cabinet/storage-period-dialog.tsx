"use client";

import { useActionState, useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { PendingSubmitButton } from "@/components/cabinet/pending-submit-button";
import {
  createStorageOrderFromDialog,
  type ServiceOrderFormState,
} from "@/lib/cabinet/bike-actions";
import {
  formatStoragePeriodPhrase,
  storageChoiceLabel,
} from "@/lib/domain/service-order/copy";
import {
  type StoragePeriodChoice,
  storagePrice,
} from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";

const INITIAL: ServiceOrderFormState = { status: "idle" };

export function StoragePeriodDialog({
  choices,
  monthPriceCents,
  triggerLabel,
  defaultBikeNote,
}: {
  choices: StoragePeriodChoice[];
  monthPriceCents: number;
  triggerLabel: string;
  defaultBikeNote: string;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (choices.length === 0) return null;

  return (
    <>
      <button
        type="button"
        className="nl-button nl-button--primary"
        onClick={() => setOpen(true)}
      >
        {triggerLabel}
      </button>
      {open ? (
        <StoragePeriodDialogPanel
          choices={choices}
          monthPriceCents={monthPriceCents}
          defaultBikeNote={defaultBikeNote}
          onClose={close}
        />
      ) : null}
    </>
  );
}

function StoragePeriodDialogPanel({
  choices,
  monthPriceCents,
  defaultBikeNote,
  onClose,
}: {
  choices: StoragePeriodChoice[];
  monthPriceCents: number;
  defaultBikeNote: string;
  onClose: () => void;
}) {
  const titleId = useId();
  const noteId = useId();
  const partial = choices.find((choice) => choice.key === "current-partial");
  const [selectedKey, setSelectedKey] = useState(choices[0]?.key ?? "next");
  const [startDay, setStartDay] = useState(
    partial?.key === "current-partial" ? partial.defaultStartDay : 1,
  );
  const [state, formAction] = useActionState(
    createStorageOrderFromDialog,
    INITIAL,
  );
  const [seenState, setSeenState] = useState(state);
  const [hideError, setHideError] = useState(false);
  if (state !== seenState) {
    setSeenState(state);
    setHideError(false);
  }

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const selected =
    choices.find((choice) => choice.key === selectedKey) ?? choices[0];
  if (!selected) return null;
  const day = selected.key === "current-partial" ? startDay : selected.startDay;
  const phrase = formatStoragePeriodPhrase({
    month: selected.month,
    startDay: day,
    monthPriceCents,
  });
  const amountCents = phrase
    ? storagePrice({
        monthPriceCents,
        month: selected.month,
        startDay: day,
      })
    : null;

  return createPortal(
    <div
      className="nl-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <button
        type="button"
        className="nl-dialog__backdrop"
        aria-label="Закрыть"
        onClick={onClose}
      />
      <div className="nl-dialog__panel">
        <h2 id={titleId} className="nl-dialog__title">
          За какой период?
        </h2>
        <form
          action={formAction}
          className="nl-dialog__body"
          onChange={() => setHideError(true)}
        >
          <input type="hidden" name="month" value={selected.month} />
          <input type="hidden" name="start_day" value={String(day)} />
          <div
            className="nl-bike-choices"
            role="radiogroup"
            aria-label="Период"
          >
            {choices.map((choice) => (
              <label key={choice.key} className="nl-bike-choices__item">
                <input
                  type="radio"
                  name="choice"
                  value={choice.key}
                  checked={selected.key === choice.key}
                  onChange={() => setSelectedKey(choice.key)}
                />
                <span>{storageChoiceLabel(choice)}</span>
                {choice.key === "current-partial" &&
                selected.key === "current-partial" ? (
                  <select
                    className="nl-input nl-bike-choices__day"
                    aria-label="День начала"
                    value={startDay}
                    onChange={(event) =>
                      setStartDay(Number(event.target.value))
                    }
                  >
                    {dayOptions(choice).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                ) : null}
              </label>
            ))}
          </div>
          <p
            className="caption nl-dialog__note"
            data-testid="storage-period-summary"
          >
            {phrase ?? "Выберите день этого месяца"}
          </p>
          <label className="nl-label" htmlFor={noteId}>
            Как узнать велосипед
            <input
              id={noteId}
              name="bike_note"
              className="nl-input"
              defaultValue={defaultBikeNote}
              maxLength={200}
            />
          </label>
          {state.status === "error" && !hideError ? (
            <p
              className="caption"
              role="alert"
              style={{ color: "var(--cancel)" }}
            >
              {state.message}
            </p>
          ) : null}
          <div className="nl-dialog__actions">
            <DialogCloseButton onClose={onClose} />
            <PendingSubmitButton
              idle={
                amountCents !== null
                  ? `Оплатить ${formatPriceRub(amountCents)}`
                  : "Оплатить"
              }
              pendingLabel="Создаём…"
              className="nl-button nl-button--primary nl-button--sm"
              disabled={amountCents === null}
            />
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function DialogCloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="nl-button nl-button--text nl-button--sm"
      onClick={onClose}
    >
      Закрыть
    </button>
  );
}

function dayOptions(
  choice: Extract<StoragePeriodChoice, { key: "current-partial" }>,
): number[] {
  const days: number[] = [];
  for (let day = choice.minStartDay; day <= choice.maxStartDay; day += 1) {
    days.push(day);
  }
  return days;
}
