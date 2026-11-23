"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { beginOnlinePaymentAction } from "@/lib/payments/checkout-actions";
import { useSingleFlight } from "@/lib/react/use-single-flight";
import { useTelegramMiniApp } from "@/lib/telegram/mini-app-context";
import { openExternalLink } from "@/lib/telegram/open-external-link";

type Props = {
  registrationId: string;
  needsReceiptContact: boolean;
  initialChecking: boolean;
  paymentFailed: boolean;
  failureHint?: string;
};

export function PaymentCheckoutPanel({
  registrationId,
  needsReceiptContact,
  initialChecking,
  paymentFailed,
  failureHint,
}: Props) {
  const router = useRouter();
  const { isMiniApp } = useTelegramMiniApp();
  const [contact, setContact] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();
  const [checking, setChecking] = useState(initialChecking);

  useEffect(() => {
    setChecking(initialChecking);
  }, [initialChecking]);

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
        return;
      }
      openExternalLink(url, false);
      setChecking(true);
    },
    [isMiniApp],
  );

  async function onPay() {
    await run(async () => {
      setError(null);
      const formData = new FormData();
      formData.set("registration_id", registrationId);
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

  const payDisabled =
    busy || checking || (needsReceiptContact && !contact.trim());

  return (
    <div
      className="nl-aside-card"
      style={{ marginTop: "var(--space-6)" }}
      data-testid="checkout-pay-panel"
    >
      {checking ? (
        <p className="body-sm" style={{ color: "var(--ink-2)", margin: 0 }}>
          Проверяем оплату… Если платёж прошёл, статус обновится через несколько
          секунд.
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
          Место за вами. Нажмите «Оплатить» — откроется защищённая форма
          Т-Банка.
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
          : checking
            ? "Проверяем оплату…"
            : paymentFailed
              ? "Попробовать снова"
              : "Оплатить"}
      </button>
    </div>
  );
}
