"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { beginOnlinePaymentAction } from "@/lib/payments/checkout-actions";
import { useSingleFlight } from "@/lib/react/use-single-flight";
import { useTelegramMiniApp } from "@/lib/telegram/mini-app-context";
import { openExternalLink } from "@/lib/telegram/open-external-link";

/** Сколько ждать перед «Вернуться к оплате» (та же сессия Т-Банка, reuse URL). */
const RETURN_TO_PAY_MS = 90_000;

type CheckoutSubject =
  | { kind: "training"; registrationId: string }
  | { kind: "service"; orderId: string };

type Props = {
  subject: CheckoutSubject;
  needsReceiptContact: boolean;
  initialChecking: boolean;
  paymentFailed: boolean;
  failureHint?: string;
  /** Текст до открытия формы банка. У тренировки — «место за вами». */
  lead?: string;
  withEquipment?: boolean;
};

const DEFAULT_LEAD =
  "Место за вами. Нажмите «Оплатить» — откроется защищённая форма Т-Банка.";

export function PaymentCheckoutPanel({
  subject,
  needsReceiptContact,
  initialChecking,
  paymentFailed,
  failureHint,
  lead = DEFAULT_LEAD,
  withEquipment = false,
}: Props) {
  const router = useRouter();
  const { isMiniApp } = useTelegramMiniApp();
  const [contact, setContact] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();
  const [checking, setChecking] = useState(initialChecking);
  /** Сразу true при возврате на страницу с незавершённым pending+Init (см. initialChecking). */
  const [canReturnToPay, setCanReturnToPay] = useState(initialChecking);
  /** Сброс таймера «Вернуться к оплате» при каждом открытии формы. */
  const [paySession, setPaySession] = useState(0);

  useEffect(() => {
    setChecking(initialChecking);
  }, [initialChecking]);

  useEffect(() => {
    if (!checking) {
      setCanReturnToPay(false);
      return;
    }
    if (paySession === 0 && initialChecking) {
      setCanReturnToPay(true);
      return;
    }
    setCanReturnToPay(false);
    const id = window.setTimeout(
      () => setCanReturnToPay(true),
      RETURN_TO_PAY_MS,
    );
    return () => window.clearTimeout(id);
  }, [checking, paySession, initialChecking]);

  useEffect(() => {
    if (!checking) return;
    const id = window.setInterval(() => router.refresh(), 4000);
    return () => window.clearInterval(id);
  }, [checking, router]);

  const openPaymentUrl = useCallback(
    (url: string) => {
      if (isMiniApp) {
        openExternalLink(url, true);
        setChecking(true);
        setPaySession((n) => n + 1);
        return;
      }
      openExternalLink(url, false);
      setChecking(true);
      setPaySession((n) => n + 1);
    },
    [isMiniApp],
  );

  async function onPay() {
    await run(async () => {
      setError(null);
      const formData = new FormData();
      if (subject.kind === "training") {
        formData.set("registration_id", subject.registrationId);
        formData.set("with_equipment", withEquipment ? "1" : "0");
      } else {
        formData.set("service_order_id", subject.orderId);
      }
      if (needsReceiptContact && contact.trim()) {
        formData.set("receipt_contact", contact.trim());
      }
      const result = await beginOnlinePaymentAction(formData);
      if (!result.ok || !result.paymentUrl) {
        setError(result.error ?? "Не удалось начать оплату");
        return;
      }
      openPaymentUrl(result.paymentUrl);
    });
  }

  const waitingForPayment = checking && !canReturnToPay;
  const payDisabled =
    busy || waitingForPayment || (needsReceiptContact && !contact.trim());

  return (
    <div
      className="nl-aside-card"
      style={{ marginTop: "var(--space-6)" }}
      data-testid="checkout-pay-panel"
    >
      {checking ? (
        <p className="body-sm" style={{ color: "var(--ink-2)", margin: 0 }}>
          {canReturnToPay
            ? "Оплата ещё не пришла. Можно снова открыть форму банка — та же платёжная сессия."
            : "Проверяем оплату… Если платёж прошёл, статус обновится через несколько секунд."}
        </p>
      ) : paymentFailed ? (
        <>
          <p
            className="body-sm"
            style={{ color: "var(--ink)", margin: 0 }}
            data-testid="checkout-payment-failed"
          >
            Оплата не прошла.
          </p>
          {failureHint ? (
            <p
              className="caption"
              style={{ color: "var(--ink-2)", margin: "var(--space-2) 0 0" }}
            >
              {failureHint}
            </p>
          ) : null}
        </>
      ) : (
        <p className="body-sm" style={{ color: "var(--ink-2)", margin: 0 }}>
          {lead}
        </p>
      )}
      {needsReceiptContact ? (
        <label className="nl-field" style={{ marginTop: "var(--space-4)" }}>
          <span className="nl-label">Email или телефон для чека</span>
          <input
            className="nl-input"
            type="text"
            name="receipt_contact"
            autoComplete="email"
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            required
            disabled={busy || checking}
          />
        </label>
      ) : null}
      {error ? (
        <p className="caption" role="alert" style={{ color: "var(--cancel)" }}>
          {error}
        </p>
      ) : null}
      <button
        type="button"
        className={`nl-button nl-button--primary nl-button--block${busy ? " nl-button--pending" : ""}`}
        style={{ marginTop: "var(--space-4)" }}
        disabled={payDisabled}
        aria-busy={busy || checking}
        data-testid="checkout-pay-button"
        onClick={() => void onPay()}
      >
        {busy
          ? "Открываем оплату…"
          : checking && !canReturnToPay
            ? "Проверяем оплату…"
            : checking
              ? "Вернуться к оплате"
              : paymentFailed
                ? "Попробовать снова"
                : "Оплатить"}
      </button>
    </div>
  );
}
