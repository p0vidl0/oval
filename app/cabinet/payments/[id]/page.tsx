import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { NlShell } from "@/components/nl/shell";
import { NlStatus } from "@/components/nl/status";
import { BackLink } from "@/components/nl/ui";
import { getServerSession } from "@/lib/auth/session";
import { formatClubDayRange } from "@/lib/domain/service-order/copy";
import { postPath } from "@/lib/feed/open-post-url";
import { isPostLive } from "@/lib/feed/publication";
import { getAnnouncementForSession } from "@/lib/feed/queries";
import { formatDateTimeRu, formatPriceRub } from "@/lib/format/datetime";
import { paymentPurpose, paymentPurposeForOrder } from "@/lib/payments/purpose";
import { getPaymentForUser } from "@/lib/payments/queries";
import { paymentStatusLabel } from "@/lib/payments/status";
import { pageDocumentTitle } from "@/lib/site/public-origin";

export const metadata: Metadata = {
  title: { absolute: pageDocumentTitle("Квитанция") },
};

type Props = { params: Promise<{ id: string }> };

export default async function PaymentReceiptPage({ params }: Props) {
  const session = await getServerSession();
  if (!session) redirect("/login?next=/cabinet");

  const { id } = await params;
  const row = await getPaymentForUser(id, session.user.id);
  if (!row) notFound();

  const { payment } = row;
  const purpose = purposeOf(row);
  const announcementHref = await rentalAnnouncementHref(row);
  const storagePeriod =
    row.kind === "storage" && row.order.periodStartsAt && row.order.periodEndsAt
      ? formatClubDayRange(row.order.periodStartsAt, row.order.periodEndsAt)
      : null;

  return (
    <NlShell tab="cabinet">
      <main className="nl-page" style={{ maxWidth: 520 }}>
        <BackLink href="/cabinet">Кабинет</BackLink>
        <p className="nl-label" style={{ marginTop: "var(--space-4)" }}>
          Квитанция
        </p>
        <h1
          className="nl-display"
          style={{ marginTop: "var(--space-2)", fontSize: 36 }}
        >
          {announcementHref ? (
            <Link href={announcementHref}>{purpose.title}</Link>
          ) : (
            purpose.title
          )}
        </h1>
        <dl
          className="nl-field"
          style={{ marginTop: "var(--space-6)", gap: "var(--space-3)" }}
        >
          {row.kind === "training" ? (
            <div>
              <dt className="nl-label">Когда</dt>
              <dd>{formatDateTimeRu(row.session.startsAt)}</dd>
            </div>
          ) : null}
          {storagePeriod ? (
            <div>
              <dt className="nl-label">Период</dt>
              <dd>{storagePeriod}</dd>
            </div>
          ) : null}
          {row.kind === "storage" && row.order.bikeNote ? (
            <div>
              <dt className="nl-label">Как узнать велосипед</dt>
              <dd>{row.order.bikeNote}</dd>
            </div>
          ) : null}
          {payment.refundedAmountCents > 0 ? (
            <div>
              <dt className="nl-label">Возврат</dt>
              <dd className="nl-mono">
                {formatPriceRub(payment.refundedAmountCents, payment.currency)}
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
              <NlStatus
                paid={
                  payment.status === "succeeded" &&
                  payment.refundedAmountCents === 0
                }
                variant={payment.status === "pending" ? "due" : "default"}
              >
                {paymentStatusLabel(payment)}
              </NlStatus>
            </dd>
          </div>
          {payment.paidAt ? (
            <div>
              <dt className="nl-label">Дата оплаты</dt>
              <dd>{formatDateTimeRu(payment.paidAt)}</dd>
            </div>
          ) : null}
          <div>
            <dt className="nl-label">Номер платежа</dt>
            <dd className="nl-mono data-sm">{payment.id}</dd>
          </div>
        </dl>
      </main>
    </NlShell>
  );
}

function purposeOf(
  row: NonNullable<Awaited<ReturnType<typeof getPaymentForUser>>>,
) {
  if (row.kind === "training") {
    return paymentPurpose({
      kind: "training",
      registrationId: row.registration.id,
      session: row.session,
    });
  }
  return paymentPurposeForOrder({
    order: row.order,
    session: row.kind === "rental" ? row.session : null,
  });
}

async function rentalAnnouncementHref(
  row: NonNullable<Awaited<ReturnType<typeof getPaymentForUser>>>,
): Promise<string | null> {
  if (row.kind !== "rental" || !row.session) return null;
  const announcement = await getAnnouncementForSession(row.session.id);
  if (!announcement || !isPostLive(announcement)) return null;
  return postPath(announcement.slug, announcement.type);
}
