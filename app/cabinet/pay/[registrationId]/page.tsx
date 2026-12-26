import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PaymentCheckoutTracker } from "@/components/analytics/payment-checkout-tracker";
import { NlShell } from "@/components/nl/shell";
import { NlStatus } from "@/components/nl/status";
import { BackLink } from "@/components/nl/ui";
import { TrainingPaymentCheckoutPanel } from "@/components/payments/training-payment-checkout-panel";
import { getServerSession } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { user } from "@/lib/db/schema";
import { formatDateTimeRu, formatPriceRub } from "@/lib/format/datetime";
import { ensurePaymentForRegistration } from "@/lib/payments/checkout";
import {
  getPaymentProviderId,
  isTbankPaymentProvider,
} from "@/lib/payments/config";
import { paymentStatusLabel } from "@/lib/payments/status";
import { syncTbankPaymentFromProvider } from "@/lib/payments/tbank/apply-bank-status";
import { tbankFailureHint } from "@/lib/payments/tbank/failure-hint";
import { isTbankProviderPaymentId } from "@/lib/payments/tbank/payment-id";
import { loadTrainingCheckoutEquipmentView } from "@/lib/payments/training-equipment-checkout";
import { readTrainingEquipmentMeta } from "@/lib/payments/training-equipment-metadata";
import { pageDocumentTitle } from "@/lib/site/public-origin";

export const metadata: Metadata = {
  title: { absolute: pageDocumentTitle("Оплата тренировки") },
};

type Props = { params: Promise<{ registrationId: string }> };

export default async function CheckoutPage({ params }: Props) {
  const session = await getServerSession();
  if (!session) {
    redirect("/login?next=/cabinet");
  }

  const { registrationId } = await params;
  const checkout = await ensurePaymentForRegistration(
    registrationId,
    session.user.id,
  );
  if (!checkout.ok) {
    notFound();
  }

  const { registration, session: training, payment } = checkout;
  if (registration.userId !== session.user.id) {
    notFound();
  }

  if (registration.paymentState === "paid") {
    redirect("/cabinet");
  }

  if (!payment) {
    redirect("/cabinet");
  }

  if (
    isTbankPaymentProvider() &&
    payment.status === "pending" &&
    isTbankProviderPaymentId(payment.externalId)
  ) {
    await syncTbankPaymentFromProvider(payment.id);
    const refreshed = await ensurePaymentForRegistration(
      registrationId,
      session.user.id,
    );
    if (refreshed.ok && refreshed.payment?.status === "succeeded") {
      redirect("/cabinet");
    }
  }

  const refreshed = await ensurePaymentForRegistration(
    registrationId,
    session.user.id,
  );
  const activePayment = (refreshed.ok ? refreshed.payment : null) ?? payment;

  const profileRows = await db
    .select({ email: user.email, phoneNumber: user.phoneNumber })
    .from(user)
    .where(eq(user.id, session.user.id))
    .limit(1);
  const profile = profileRows[0];
  const needsReceiptContact = !profile?.email && !profile?.phoneNumber;
  const provider = getPaymentProviderId();
  const tbankLive = isTbankPaymentProvider();
  const mockMode = provider === "mock";
  const initialChecking =
    tbankLive &&
    activePayment.status === "pending" &&
    isTbankProviderPaymentId(activePayment.externalId);

  const equipment = await loadTrainingCheckoutEquipmentView({
    userId: session.user.id,
    sessionId: training.id,
    trainingPriceCents: training.priceCents,
    currency: training.currency,
  });

  return (
    <NlShell tab="cabinet">
      <PaymentCheckoutTracker
        registrationId={registrationId}
        sessionId={training.id}
      />
      <main className="nl-page" style={{ maxWidth: 520 }}>
        <BackLink href="/cabinet">Кабинет</BackLink>
        <h1
          className="nl-display"
          style={{ marginTop: "var(--space-4)", fontSize: 36 }}
          data-testid="checkout-title"
        >
          Оплата тренировки
        </h1>
        <dl
          className="nl-field"
          style={{ marginTop: "var(--space-6)", gap: "var(--space-3)" }}
        >
          <div>
            <dt className="nl-label">Тренировка</dt>
            <dd>{training.title}</dd>
          </div>
          <div>
            <dt className="nl-label">Когда</dt>
            <dd className="nl-mono data-sm">
              {formatDateTimeRu(training.startsAt)}
            </dd>
          </div>
          {activePayment.status === "pending" ||
          activePayment.status === "failed" ? null : (
            <>
              <div>
                <dt className="nl-label">Сумма</dt>
                <dd className="nl-mono" style={{ fontSize: 20 }}>
                  {formatPriceRub(
                    activePayment.amountCents,
                    activePayment.currency,
                  )}
                </dd>
              </div>
              <div>
                <dt className="nl-label">Статус</dt>
                <dd>
                  {activePayment.status === "succeeded" ? (
                    <NlStatus paid>Оплачено</NlStatus>
                  ) : (
                    activePayment.status
                  )}
                </dd>
              </div>
            </>
          )}
        </dl>

        {activePayment.status === "pending" ||
        activePayment.status === "failed" ? (
          <TrainingPaymentCheckoutPanel
            registrationId={registrationId}
            equipment={equipment}
            needsReceiptContact={needsReceiptContact}
            initialChecking={initialChecking}
            paymentFailed={activePayment.status === "failed"}
            failureHint={
              activePayment.status === "failed"
                ? tbankFailureHint(activePayment.metadata)
                : undefined
            }
            displayAmountCents={activePayment.amountCents}
            currency={activePayment.currency}
            initialWithEquipment={
              readTrainingEquipmentMeta(activePayment.metadata).withEquipment
            }
            paymentStatusLabel={
              activePayment.status === "failed"
                ? paymentStatusLabel(activePayment)
                : undefined
            }
            bankCheckout={tbankLive}
          />
        ) : null}

        {activePayment.status === "pending" && mockMode ? (
          <div
            className="nl-aside-card"
            style={{ marginTop: "var(--space-6)" }}
          >
            <p className="body-sm" style={{ color: "var(--ink-2)", margin: 0 }}>
              Место за вами. Онлайн-оплата пока недоступна — оплатите тренировку
              на месте у тренера, он отметит оплату.
            </p>
            <Link
              href="/cabinet"
              className="nl-button nl-button--block"
              style={{ marginTop: "var(--space-4)" }}
            >
              В кабинет
            </Link>
          </div>
        ) : null}

        {activePayment.status === "pending" && !tbankLive && !mockMode ? (
          <div
            className="nl-aside-card"
            style={{ marginTop: "var(--space-6)" }}
          >
            <p className="body-sm" style={{ color: "var(--ink-2)", margin: 0 }}>
              Онлайн-оплата не настроена. Уточните у организаторов.
            </p>
            <Link
              href="/cabinet"
              className="nl-button nl-button--block"
              style={{ marginTop: "var(--space-4)" }}
            >
              В кабинет
            </Link>
          </div>
        ) : null}

        {activePayment.status === "succeeded" ? (
          <Link
            href={`/cabinet/payments/${activePayment.id}`}
            className="nl-button nl-button--text"
            style={{ marginTop: "var(--space-6)" }}
          >
            Квитанция
          </Link>
        ) : null}
      </main>
    </NlShell>
  );
}
