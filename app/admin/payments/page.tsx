import type { Metadata } from "next";
import Link from "next/link";
import { AdminBanner } from "@/components/admin/admin-badges";
import { Pagination } from "@/components/admin/pagination";
import { AdminRegistrationRowActions } from "@/components/admin/registration-row-actions";
import { AdminServiceOrderRowActions } from "@/components/admin/service-order-row-actions";
import { FilterNav } from "@/components/nl/filter-nav";
import {
  listAdminMoney,
  type MoneyKind,
  type MoneyTab,
} from "@/lib/admin/money-queue";
import { parsePageRequest } from "@/lib/admin/pagination";
import {
  adminMarkPaidForm,
  adminMarkRefundedForm,
  adminRemoveRegistrationForm,
  adminTransferPaymentForm,
} from "@/lib/admin/registration-actions";
import { describeRegistration } from "@/lib/domain/registration/describe";
import { storageListLeading } from "@/lib/domain/service-order/copy";
import {
  formatPriceRub,
  formatShortListDate,
  formatTimeHm,
} from "@/lib/format/datetime";
import { pageDocumentTitle } from "@/lib/site/public-origin";
import { listTransferTargets } from "@/lib/training/admin-queries";

export const metadata: Metadata = {
  title: { absolute: pageDocumentTitle("Оплата") },
};

type Props = {
  searchParams: Promise<{
    tab?: string;
    kind?: string;
    page?: string;
    size?: string;
    done?: string;
    error?: string;
  }>;
};

const BASE_PATH = "/admin/payments";

const TABS: { key: MoneyTab; label: string }[] = [
  { key: "unpaid", label: "Ждут оплаты" },
  { key: "refunds", label: "Возвраты" },
];

const KINDS: { key: MoneyKind; label: string }[] = [
  { key: "all", label: "Все" },
  { key: "training", label: "Тренировки" },
  { key: "rental", label: "Аренда" },
  { key: "storage", label: "Хранение" },
];

const EMPTY: Record<MoneyTab, string> = {
  unpaid: "Неоплаченных записей и заказов нет.",
  refunds: "Нет оплат, которые нужно вернуть.",
};

const HINT: Record<MoneyTab, string> = {
  unpaid:
    "Платные записи, аренда велосипеда клуба и хранение, где оплату ещё не отметили. Прошедшие тренировки тоже здесь.",
  refunds:
    "Оплаты на отменённых тренировках: записи и аренда велосипеда клуба. Оформите возврат или, для записи, перенесите оплату.",
};

function paymentsHref(tab: MoneyTab, kind: MoneyKind) {
  const params = new URLSearchParams();
  if (tab !== "unpaid") params.set("tab", tab);
  if (kind !== "all") params.set("kind", kind);
  const query = params.toString();
  return query ? `${BASE_PATH}?${query}` : BASE_PATH;
}

function sessionLabel(session: { startsAt: Date; title: string }) {
  return `${formatShortListDate(session.startsAt)} · ${formatTimeHm(session.startsAt)} — ${session.title}`;
}

function parseKind(raw: string | undefined): MoneyKind {
  if (raw === "training" || raw === "rental" || raw === "storage") return raw;
  return "all";
}

export default async function AdminPaymentsPage({ searchParams }: Props) {
  const params = await searchParams;
  const tab: MoneyTab = params.tab === "refunds" ? "refunds" : "unpaid";
  const kind = parseKind(params.kind);
  const request = parsePageRequest(params.page, params.size);
  const [result, targets] = await Promise.all([
    listAdminMoney({ tab, kind, request }),
    listTransferTargets(),
  ]);
  const returnTo = paymentsHref(tab, kind);

  return (
    <main>
      <div className="nl-admin-head">
        <h1 className="nl-page-title nl-page-title--admin">Оплата</h1>
      </div>
      {params.error ? (
        <AdminBanner tone="error">{params.error}</AdminBanner>
      ) : null}
      {params.done ? <AdminBanner tone="ok">{params.done}</AdminBanner> : null}

      <FilterNav
        label="Раздел оплат"
        value={paymentsHref(tab, kind)}
        options={TABS.map((item) => ({
          href: paymentsHref(item.key, kind),
          label: item.label,
        }))}
      />
      <FilterNav
        label="Вид оплаты"
        value={paymentsHref(tab, kind)}
        options={KINDS.map((item) => ({
          href: paymentsHref(tab, item.key),
          label: item.label,
        }))}
      />
      <p
        className="caption"
        style={{ color: "var(--ink-muted)", margin: "0 0 var(--space-4)" }}
      >
        {HINT[tab]}
      </p>

      {result.total === 0 ? (
        <p className="caption">{EMPTY[tab]}</p>
      ) : (
        <div className="nl-table-wrap">
          <table className="nl-table nl-table--valign-middle">
            <thead>
              <tr>
                <th>За что</th>
                <th>Участник</th>
                <th>Сумма</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((row) => (
                <tr key={`${row.kind}-${row.id}`}>
                  <td>{subject(row, tab)}</td>
                  <td>
                    <Link href={`/admin/registrations?user=${row.user.id}`}>
                      {row.user.name || row.user.email}
                    </Link>
                    {row.user.name ? (
                      <>
                        <br />
                        <span className="nl-mono data-sm nl-muted">
                          {row.user.email}
                        </span>
                      </>
                    ) : null}
                  </td>
                  <td className="nl-mono nl-nowrap">
                    {formatPriceRub(row.amountCents, row.currency)}
                  </td>
                  <td>
                    {row.kind === "training" ? (
                      <AdminRegistrationRowActions
                        registrationId={row.registration.id}
                        participantName={
                          row.user.name?.trim() || row.user.email || undefined
                        }
                        actions={
                          describeRegistration({
                            registration: row.registration,
                            session: row.session,
                            viewer: "staff",
                            now: new Date(),
                          }).actions
                        }
                        priceCents={row.amountCents}
                        currentSessionId={row.session.id}
                        transferTargets={targets
                          .filter((target) => target.id !== row.session.id)
                          .map((target) => ({
                            sessionId: target.id,
                            label: sessionLabel(target),
                          }))}
                        markPaidAction={adminMarkPaidForm}
                        refundAction={adminMarkRefundedForm}
                        transferAction={adminTransferPaymentForm}
                        removeAction={adminRemoveRegistrationForm}
                      />
                    ) : (
                      <AdminServiceOrderRowActions
                        orderId={row.order.id}
                        kind={row.kind}
                        actions={row.view.actions}
                        amountCents={row.amountCents}
                        participantName={
                          row.user.name?.trim() || row.user.email || undefined
                        }
                        returnTo={returnTo}
                        periodStartsAt={row.order.periodStartsAt?.toISOString()}
                        periodEndsAt={row.order.periodEndsAt?.toISOString()}
                        onsiteRefund={
                          row.paymentMethod === "cash" ||
                          row.paymentMethod === "bank_transfer"
                        }
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pagination
        basePath={BASE_PATH}
        params={{
          tab: tab === "unpaid" ? undefined : tab,
          kind: kind === "all" ? undefined : kind,
        }}
        page={result.page}
        pageCount={result.pageCount}
        total={result.total}
        size={result.size}
      />
    </main>
  );
}

function subject(
  row: Awaited<ReturnType<typeof listAdminMoney>>["items"][number],
  tab: MoneyTab,
) {
  if (row.kind === "training") {
    return (
      <Link
        href={`/admin/sessions/${row.session.id}?filter=${
          tab === "refunds" ? "paid" : "unpaid"
        }`}
      >
        {sessionLabel(row.session)}
      </Link>
    );
  }
  if (row.kind === "rental") {
    return row.session ? (
      <Link href={`/admin/sessions/${row.session.id}`}>
        Аренда · {sessionLabel(row.session)}
      </Link>
    ) : (
      "Аренда"
    );
  }
  return (
    <Link href={`/admin/bikes?month=${row.order.periodMonth ?? ""}`}>
      Хранение · {storageListLeading(row.order)}
    </Link>
  );
}
