"use client";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal, useFormStatus } from "react-dom";

type Props = {
  title: string;
  triggerLabel: ReactNode;
  triggerClassName?: string;
  triggerDisabled?: boolean;
  /** `menuitem`, когда триггер — пункт меню «…» (`AdminMenu`). */
  triggerRole?: "menuitem";
  /** Широкая панель для форм с несколькими колонками. */
  wide?: boolean;
  children: (close: () => void) => ReactNode;
};

/** Модальное окно с кнопкой-триггером: портал, Esc, фокус, блок прокрутки. */
export function AdminDialog({
  title,
  triggerLabel,
  triggerClassName = "nl-button",
  triggerDisabled,
  triggerRole,
  wide,
  children,
}: Props) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const focusable = panelRef.current?.querySelector<HTMLElement>(
      "input, textarea, select, button",
    );
    focusable?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  return (
    <>
      <button
        type="button"
        className={triggerClassName}
        role={triggerRole}
        disabled={triggerDisabled}
        onClick={() => setOpen(true)}
      >
        {triggerLabel}
      </button>
      {open
        ? createPortal(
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
                onClick={close}
              />
              <div
                ref={panelRef}
                className={`nl-dialog__panel${wide ? " nl-dialog__panel--wide" : ""}`}
              >
                <h2 id={titleId} className="nl-dialog__title">
                  {title}
                </h2>
                {children(close)}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function DialogSubmitButton({
  submitLabel,
  submitClassName,
}: {
  submitLabel: ReactNode;
  submitClassName: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={`${submitClassName}${pending ? " nl-button--pending" : ""}`}
      disabled={pending}
      aria-busy={pending}
    >
      {pending ? "Отправляем…" : submitLabel}
    </button>
  );
}

export function DialogActions({
  onCancel,
  submitLabel,
  submitClassName = "nl-button nl-button--primary nl-button--sm",
}: {
  onCancel: () => void;
  submitLabel: ReactNode;
  submitClassName?: string;
}) {
  return (
    <div className="nl-dialog__actions">
      <button
        type="button"
        className="nl-button nl-button--text nl-button--sm"
        onClick={onCancel}
      >
        Отмена
      </button>
      <DialogSubmitButton
        submitLabel={submitLabel}
        submitClassName={submitClassName}
      />
    </div>
  );
}

/** Кнопки «Наличными» / «Переводом» в диалоге оплаты (одна отправка формы). */
export function MarkPaidMethodButtons() {
  const { pending } = useFormStatus();
  const pendingClass = pending ? " nl-button--pending" : "";
  return (
    <div className="nl-mark-paid__methods">
      <button
        type="submit"
        name="method"
        value="cash"
        disabled={pending}
        aria-busy={pending}
        className={`nl-button nl-button--primary nl-mark-paid__method${pendingClass}`}
      >
        {pending ? "Сохраняем…" : "Наличными"}
      </button>
      <button
        type="submit"
        name="method"
        value="bank_transfer"
        disabled={pending}
        aria-busy={pending}
        className={`nl-button nl-button--primary nl-mark-paid__method${pendingClass}`}
      >
        {pending ? "Сохраняем…" : "Переводом"}
      </button>
    </div>
  );
}
