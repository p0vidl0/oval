import { and, eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { NlShell } from "@/components/nl/shell";
import { NlStatus } from "@/components/nl/status";
import { BackLink } from "@/components/nl/ui";
import { PaymentCheckoutPanel } from "@/components/payments/checkout-panel";
import { getServerSession } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { registrations, serviceOrders, user } from "@/lib/db/schema";
import { formatClubDayRange } from "@/lib/domain/service-order/copy";
import { formatDateTimeRu, formatPriceRub } from "@/lib/format/datetime";
import { ensurePaymentForServiceOrder } from "@/lib/payments/checkout";
import {
  getPaymentProviderId,
  isTbankPaymentProvider,
} from "@/lib/payments/config";
import { paymentPurposeForOrder } from "@/lib/payments/purpose";
import { paymentStatusLabel } from "@/lib/payments/status";
import { syncTbankPaymentFromProvider } from "@/lib/payments/tbank/apply-bank-status";
import { tbankFailureHint } from "@/lib/payments/tbank/failure-hint";
import { isTbankProviderPaymentId } from "@/lib/payments/tbank/payment-id";
import { BUNDLED_EQUIPMENT_MESSAGE } from "@/lib/payments/training-equipment-checkout";
import { pageDocumentTitle } from "@/lib/site/public-origin";

export const metadata: Metadata = {
  title: { absolute: pageDocumentTitle("Оплата услуги") },
};

type Props = { params: Promise<{ orderId: string }> };

const SERVICE_LEAD = "Нажмите «Оплатить» — откроется защищённая форма Т-Банка.";

export default async function ServiceCheckoutPage({ params }: Props) {
  const session = await getServerSession();
  if (!session) {
    redirect("/login?next=/cabinet");
  }

  const { orderId } = await params;
  const checkout = await ensurePaymentForServiceOrder(orderId, session.user.id);
  if (!checkout.ok) {
    if (checkout.error === BUNDLED_EQUIPMENT_MESSAGE) {
      const payHref = await bundledTrainingPayHref(orderId, session.user.id);
      return (
        <NlShell tab="cabinet">
          <main className="nl-page" style={{ maxWidth: 520 }}>
            <BackLink href="/cabinet">Кабинет</BackLink>
            <h1
              className="nl-display"
              style={{ marginTop: "var(--space-4)", fontSize: 36 }}
            >
              Оплата услуги
            </h1>
            <p className="body-sm" style={{ marginTop: "var(--space-6)" }}>
              {BUNDLED_EQUIPMENT_MESSAGE}.
            </p>
            {payHref ? (
              <Link
                href={payHref}
                className="nl-button nl-button--block"
                style={{ marginTop: "var(--space-4)" }}
              >
                К оплате тренировки
              </Link>
            ) : null}
          </main>
        </NlShell>
      );
    }
    notFound();
  }
  if (checkout.alreadyPaid || !checkout.payment) {
    redirect("/cabinet");
  }

  if (
    isTbankPaymentProvider() &&
    checkout.payment.status === "pending" &&
    isTbankProviderPaymentId(checkout.payment.externalId)
  ) {
    await syncTbankPaymentFromProvider(checkout.payment.id);
    const refreshed = await ensurePaymentForServiceOrder(
      orderId,
      session.user.id,
    );
    if (
      refreshed.ok &&
      (refreshed.alreadyPaid || refreshed.payment?.status === "succeeded")
    ) {
      redirect("/cabinet");
    }
  }

  const refreshed = await ensurePaymentForServiceOrder(
    orderId,
    session.user.id,
  );
  if (!refreshed.ok) {
    if (refreshed.error === BUNDLED_EQUIPMENT_MESSAGE) {
      redirect("/cabinet");
    }
    notFound();
  }
  if (refreshed.alreadyPaid || !refreshed.payment) {
    redirect("/cabinet");
  }
  const { order, session: training, payment } = refreshed;
  const purpose = paymentPurposeForOrder({ order, session: training });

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
    payment.status === "pending" &&
    isTbankProviderPaymentId(payment.externalId);
  const period =
    order.kind === "storage" && order.periodStartsAt && order.periodEndsAt
      ? formatClubDayRange(order.periodStartsAt, order.periodEndsAt)
      : null;

  return (
    <NlShell tab="cabinet">
      <main className="nl-page" style={{ maxWidth: 520 }}>
        <BackLink href="/cabinet">Кабинет</BackLink>
        <h1
          className="nl-display"
          style={{ marginTop: "var(--space-4)", fontSize: 36 }}
          data-testid="checkout-title"
        >
          {purpose.title}
        </h1>
        <dl
          className="nl-field"
          style={{ marginTop: "var(--space-6)", gap: "var(--space-3)" }}
        >
          {period ? (
            <div>
              <dt className="nl-label">Период</dt>
              <dd>{period}</dd>
            </div>
          ) : null}
          {training ? (
            <div>
              <dt className="nl-label">Тренировка</dt>
              <dd>
                {training.title}
                <span className="nl-mono data-sm">
                  {" "}
                  · {formatDateTimeRu(training.startsAt)}
                </span>
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="nl-label">Сумма</dt>
            <dd className="nl-mono" style={{ fontSize: 20 }}>
              {formatPriceRub(payment.amountCents, payment.currency)}
            </dd>
          </div>
          <div>
            <dt className="nl-label">Статус</dt>
            <dd>
              {payment.status === "pending" ? (
                <NlStatus variant="due">
                  Ждёт оплаты ·{" "}
                  {formatPriceRub(payment.amountCents, payment.currency)}
                </NlStatus>
              ) : payment.status === "succeeded" ? (
                <NlStatus paid>Оплачено</NlStatus>
              ) : payment.status === "failed" ? (
                <NlStatus variant="due">{paymentStatusLabel(payment)}</NlStatus>
              ) : (
                payment.status
              )}
            </dd>
          </div>
        </dl>

        {(payment.status === "pending" || payment.status === "failed") &&
        tbankLive ? (
          <PaymentCheckoutPanel
            subject={{ kind: "service", orderId }}
            needsReceiptContact={needsReceiptContact}
            initialChecking={initialChecking}
            paymentFailed={payment.status === "failed"}
            failureHint={
              payment.status === "failed"
                ? tbankFailureHint(payment.metadata)
                : undefined
            }
            lead={SERVICE_LEAD}
          />
        ) : null}

        {payment.status === "pending" && mockMode ? (
          <div
            className="nl-aside-card"
            style={{ marginTop: "var(--space-6)" }}
          >
            <p className="body-sm" style={{ color: "var(--ink-2)", margin: 0 }}>
              Онлайн-оплата пока недоступна — оплатите тренеру на месте, он
              отметит оплату.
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

        {payment.status === "pending" && !tbankLive && !mockMode ? (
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

        {payment.status === "succeeded" ? (
          <Link
            href={`/cabinet/payments/${payment.id}`}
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

async function bundledTrainingPayHref(orderId: string, userId: string) {
  const rows = await db
    .select({
      sessionId: serviceOrders.trainingSessionId,
      registrationId: registrations.id,
    })
    .from(serviceOrders)
    .innerJoin(
      registrations,
      and(
        eq(registrations.userId, serviceOrders.userId),
        eq(registrations.trainingSessionId, serviceOrders.trainingSessionId),
        eq(registrations.status, "active"),
      ),
    )
    .where(and(eq(serviceOrders.id, orderId), eq(serviceOrders.userId, userId)))
    .limit(1);
  const registrationId = rows[0]?.registrationId;
  return registrationId ? `/cabinet/pay/${registrationId}` : null;
}
