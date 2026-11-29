import type { Metadata } from "next";
import Link from "next/link";
import { AdminBanner } from "@/components/admin/admin-badges";
import {
  AcceptStoragePaymentDialog,
  BikeTariffForms,
} from "@/components/admin/bike-admin";
import { AdminServiceOrderRowActions } from "@/components/admin/service-order-row-actions";
import { FilterNav } from "@/components/nl/filter-nav";
import { NlStatus } from "@/components/nl/status";
import {
  listStorageMonths,
  listStorageOrdersForMonth,
  listUpcomingRentals,
} from "@/lib/bike-services/queries";
import { listServiceTariffs } from "@/lib/bike-services/tariffs";
import {
  storageAdminRefundCaption,
  storageAdminStatusLabel,
} from "@/lib/domain/service-order/admin-storage-status";
import {
  clubDate,
  currentClubMonth,
  monthNominativeTitle,
  nextMonthAvailable,
  shiftClubMonth,
} from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";
import { pageDocumentTitle } from "@/lib/site/public-origin";

export const metadata: Metadata = {
  title: { absolute: pageDocumentTitle("Велосипеды") },
};

type Props = {
  searchParams: Promise<{ month?: string; done?: string; error?: string }>;
};

export default async function AdminBikesPage({ searchParams }: Props) {
  const params = await searchParams;
  const now = new Date();
  const current = currentClubMonth(now);
  const next = shiftClubMonth(current, 1);
  const [tariffs, months, rentals] = await Promise.all([
    listServiceTariffs(),
    listStorageMonths(),
    listUpcomingRentals(now),
  ]);
  const month =
    params.month && /^(\d{4})-(\d{2})$/.test(params.month)
      ? params.month
      : current;
  const storage = await listStorageOrdersForMonth(month, now);
  const tabMonths = [
    current,
    next,
    ...months.filter((item) => item !== current && item !== next),
  ];
  const returnTo =
    month === current ? "/admin/bikes" : `/admin/bikes?month=${month}`;

  return (
    <main>
      <div className="nl-admin-head">
        <h1 className="nl-page-title nl-page-title--admin">Велосипеды</h1>
      </div>
      {params.error ? (
        <AdminBanner tone="error">{params.error}</AdminBanner>
      ) : null}
      {params.done ? <AdminBanner tone="ok">{params.done}</AdminBanner> : null}

      <BikeTariffForms
        storageEnabled={tariffs.storage.enabled}
        storagePriceCents={tariffs.storage.priceCents}
        rentalEnabled={tariffs.rental.enabled}
        rentalPriceCents={tariffs.rental.priceCents}
        rentalCapacity={tariffs.rental.rentalCapacity}
      />

      <h2
        className="nl-display"
        style={{
          marginTop: "var(--space-8)",
          marginBottom: "var(--space-4)",
        }}
      >
        Хранение
      </h2>
      <FilterNav
        label="Месяц хранения"
        value={monthHref(month, current)}
        options={tabMonths.map((item) => ({
          href: monthHref(item, current),
          label: monthNominativeTitle(item),
        }))}
      />
      <div style={{ margin: "var(--space-4) 0" }}>
        <AcceptStoragePaymentDialog
          monthPriceCents={tariffs.storage.priceCents}
          returnTo={returnTo}
          months={
            nextMonthAvailable(now)
              ? [
                  { value: current, label: monthNominativeTitle(current) },
                  { value: next, label: monthNominativeTitle(next) },
                ]
              : [{ value: current, label: monthNominativeTitle(current) }]
          }
        />
      </div>
      {storage.length === 0 ? (
        <p className="caption">Заказов за этот месяц нет.</p>
      ) : (
        <div className="nl-table-wrap">
          <table className="nl-table">
            <thead>
              <tr>
                <th>Участник</th>
                <th>Период</th>
                <th>Статус</th>
                <th>Сумма</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              {storage.map((row) => {
                const refundCaption = storageAdminRefundCaption(row.order);
                return (
                  <tr key={row.order.id}>
                    <td>
                      <Link
                        href={`/admin/registrations?user=${row.order.userId}`}
                      >
                        {row.userName || row.userEmail}
                      </Link>
                    </td>
                    <td>{periodLabel(row.order.periodStartsAt)}</td>
                    <td>
                      <NlStatus variant={row.view.variant}>
                        {storageAdminStatusLabel(row.view.label, row.order)}
                      </NlStatus>
                      {refundCaption ? (
                        <p
                          className="caption"
                          style={{
                            margin: "var(--space-1) 0 0",
                            color: "var(--ink-muted)",
                          }}
                        >
                          {refundCaption}
                        </p>
                      ) : null}
                    </td>
                    <td className="nl-mono">
                      {formatPriceRub(
                        row.order.amountCents,
                        row.order.currency,
                      )}
                    </td>
                    <td>
                      <AdminServiceOrderRowActions
                        orderId={row.order.id}
                        kind="storage"
                        actions={row.view.actions}
                        amountCents={row.order.amountCents}
                        participantName={
                          row.userName ?? row.userEmail ?? undefined
                        }
                        returnTo={returnTo}
                        periodStartsAt={row.order.periodStartsAt?.toISOString()}
                        periodEndsAt={row.order.periodEndsAt?.toISOString()}
                        onsiteRefund={
                          row.paymentMethod === "cash" ||
                          row.paymentMethod === "bank_transfer"
                        }
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="nl-display" style={{ marginTop: "var(--space-8)" }}>
        Аренда
      </h2>
      {rentals.sessions.length === 0 ? (
        <p className="caption">Ближайших тренировок нет.</p>
      ) : (
        <ul className="nl-list-rows">
          {rentals.sessions.map((item) => (
            <li
              key={item.session.id}
              style={{ marginBottom: "var(--space-4)" }}
            >
              <Link href={`/admin/sessions/${item.session.id}`}>
                {item.session.title}
              </Link>
              <p className="caption">
                {item.taken} из {rentals.tariff.rentalCapacity ?? "∞"}
              </p>
              {item.orders.length === 0 ? (
                <p className="caption">Никто не брал велосипед клуба.</p>
              ) : (
                <ul className="nl-list-rows">
                  {item.orders.map((order) => (
                    <li key={order.order.id} className="nl-list-row">
                      <div className="nl-list-row__main">
                        <Link
                          href={`/admin/registrations?user=${order.order.userId}`}
                        >
                          {order.userName || order.userEmail}
                        </Link>
                        <p className="caption" style={{ margin: 0 }}>
                          <NlStatus variant={order.view.variant}>
                            {order.view.label}
                          </NlStatus>
                        </p>
                      </div>
                      <AdminServiceOrderRowActions
                        orderId={order.order.id}
                        kind="rental"
                        actions={order.view.actions}
                        amountCents={order.order.amountCents}
                        participantName={
                          order.userName ?? order.userEmail ?? undefined
                        }
                        returnTo={returnTo}
                        onsiteRefund={
                          order.paymentMethod === "cash" ||
                          order.paymentMethod === "bank_transfer"
                        }
                      />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function monthHref(month: string, current: string) {
  return month === current ? "/admin/bikes" : `/admin/bikes?month=${month}`;
}

function periodLabel(startsAt: Date | null): string {
  if (!startsAt) return "—";
  const day = clubDate(startsAt).day;
  return day <= 1 ? "весь месяц" : `с ${day}-го`;
}
