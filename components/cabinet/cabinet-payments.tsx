import Link from "next/link";
import { NlStatus } from "@/components/nl/status";
import { cabinetPaymentRow } from "@/lib/payments/cabinet-row";
import type { UserPayment } from "@/lib/payments/queries";

export function CabinetPayments({
  payments,
  showAll,
  keepHistory,
}: {
  payments: UserPayment[];
  showAll: boolean;
  keepHistory: boolean;
}) {
  if (payments.length === 0) return null;
  const visible = showAll ? payments : payments.slice(0, 5);
  return (
    <section
      id="payments"
      className="nl-cabinet-section"
      data-testid="cabinet-payments"
    >
      <h2 className="nl-display nl-cabinet-section__title">Платежи</h2>
      <div className="nl-cabinet-panel">
        <ul className="nl-cabinet-history">
          {visible.map((row) => {
            const line = cabinetPaymentRow(paymentInput(row));
            return (
              <li key={row.payment.id}>
                <Link
                  href={`/cabinet/payments/${row.payment.id}`}
                  className="nl-cabinet-history__row nl-cabinet-payments-link"
                >
                  <span className="nl-cabinet-history__main">
                    <span className="nl-cabinet-history__date">
                      {line.leading}
                    </span>
                    <span className="nl-cabinet-history__title">
                      {line.title}
                    </span>
                  </span>
                  <NlStatus variant={line.variant} paid={line.paid}>
                    {line.status}
                  </NlStatus>
                </Link>
              </li>
            );
          })}
        </ul>
        {!showAll && payments.length > 5 ? (
          <Link
            href={cabinetSectionHref("payments", {
              history: keepHistory,
              payments: true,
            })}
            className="nl-button nl-button--block nl-cabinet-history__more"
          >
            Все платежи
          </Link>
        ) : null}
      </div>
    </section>
  );
}

export function cabinetSectionHref(
  section: "history" | "payments",
  flags: { history: boolean; payments: boolean },
): string {
  const params = new URLSearchParams();
  if (flags.history || section === "history") params.set("history", "all");
  if (flags.payments || section === "payments") params.set("payments", "all");
  return `/cabinet?${params.toString()}#${section}`;
}

function paymentInput(row: UserPayment) {
  const payment = {
    status: row.payment.status,
    amountCents: row.payment.amountCents,
    currency: row.payment.currency,
    refundedAmountCents: row.payment.refundedAmountCents,
    metadata: row.payment.metadata,
  };
  if (row.kind === "training") {
    return {
      ...payment,
      kind: "training" as const,
      startsAt: row.session.startsAt,
      title: row.session.title,
    };
  }
  if (row.kind === "rental") {
    return {
      ...payment,
      kind: "rental" as const,
      startsAt: row.session?.startsAt ?? null,
    };
  }
  return {
    ...payment,
    kind: "storage" as const,
    periodMonth: row.order.periodMonth,
    periodStartsAt: row.order.periodStartsAt,
  };
}
