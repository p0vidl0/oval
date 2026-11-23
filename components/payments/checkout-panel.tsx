"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { beginOnlinePaymentAction } from "@/lib/payments/checkout-actions";
import { useTelegramMiniApp } from "@/lib/telegram/mini-app-context";
import { openExternalLink } from "@/lib/telegram/open-external-link";

type Props = {
  registrationId: string;
  needsReceiptContact: boolean;
  initialChecking: boolean;
};

export function PaymentCheckoutPanel({
  registrationId,
  needsReceiptContact,
  initialChecking,
}: Props) {
  const router = useRouter();
  const { isMiniApp } = useTelegramMiniApp();
  const [contact, setContact] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [checking, setChecking] = useState(initialChecking);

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
    },
    [isMiniApp],
  );

  async function onPay() {
    setError(null);
    setPending(true);
    const formData = new FormData();
    formData.set("registration_id", registrationId);
    if (needsReceiptContact && contact.trim()) {
      formData.set("receipt_contact", contact.trim());
    }
    const result = await beginOnlinePaymentAction(formData);
    setPending(false);
    if (!result.ok || !result.paymentUrl) {
      setError(result.error ?? "Не удалось начать оплату");
      return;
    }
    openPaymentUrl(result.paymentUrl);
  }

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
        className="nl-button nl-button--primary nl-button--block"
        style={{ marginTop: "var(--space-4)" }}
        disabled={pending || (needsReceiptContact && !contact.trim())}
        data-testid="checkout-pay-button"
        onClick={() => void onPay()}
      >
        {pending ? "Открываем оплату…" : "Оплатить"}
      </button>
    </div>
  );
}
