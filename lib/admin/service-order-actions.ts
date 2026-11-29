"use server";

import { redirect } from "next/navigation";
import type { PageRequest } from "@/lib/admin/pagination";
import { requireCapability } from "@/lib/admin/require-capability";
import { searchUsersForAdminPaged } from "@/lib/admin/user-queries";
import { applyServiceOrderEffects } from "@/lib/app/effects";
import {
  cancelServiceOrder,
  refundServiceOrder,
  staffAcceptServicePayment,
} from "@/lib/bike-services/service";
import { updateServiceTariff } from "@/lib/bike-services/tariffs";
import { markServiceOrderPaid } from "@/lib/payments/mark-paid";
import { safeInternalPath } from "@/lib/site/safe-internal-path";

export type AdminFormState =
  | { status: "idle" }
  | { status: "saved" }
  | { status: "error"; message: string };

function onsiteMethod(formData: FormData) {
  const method = String(formData.get("method") ?? "");
  if (method === "cash" || method === "bank_transfer") return method;
  return null;
}

function flash(path: string, key: "done" | "error", value: string): never {
  const url = new URL(
    safeInternalPath(path, "/admin/payments"),
    "https://internal.invalid",
  );
  url.searchParams.set(key, value);
  redirect(`${url.pathname}${url.search}`);
}

export async function searchUsersForBikesAction(query: string, page: number) {
  await requireCapability("payments.refund");
  const request: PageRequest = { page: Math.max(1, page), size: 10 };
  return searchUsersForAdminPaged(query, request);
}

export async function markServiceOrderPaidForm(formData: FormData) {
  const session = await requireCapability("payments.refund");
  const returnTo = String(formData.get("return_to") ?? "/admin/payments");
  const orderId = String(formData.get("order_id") ?? "");
  const method = onsiteMethod(formData);
  if (!method) flash(returnTo, "error", "Выберите способ оплаты");
  const result = await markServiceOrderPaid({
    orderId,
    method,
    actorUserId: session.user.id,
  });
  if (!result.ok) flash(returnTo, "error", result.error);
  await applyServiceOrderEffects();
  flash(returnTo, "done", "Оплата отмечена");
}

export async function cancelServiceOrderAdminForm(formData: FormData) {
  const session = await requireCapability("payments.refund");
  const returnTo = String(formData.get("return_to") ?? "/admin/payments");
  const orderId = String(formData.get("order_id") ?? "");
  const result = await cancelServiceOrder({
    orderId,
    actorUserId: session.user.id,
    viewer: "staff",
    source: "admin",
  });
  if (!result.ok) flash(returnTo, "error", result.error);
  await applyServiceOrderEffects({ sessionIds: [result.sessionId] });
  flash(returnTo, "done", "Заказ отменён");
}

export async function refundRentalOrderForm(formData: FormData) {
  const session = await requireCapability("payments.refund");
  const returnTo = String(formData.get("return_to") ?? "/admin/payments");
  const result = await refundServiceOrder({
    orderId: String(formData.get("order_id") ?? ""),
    actorUserId: session.user.id,
    mode: "full",
  });
  if (!result.ok) flash(returnTo, "error", result.error);
  await applyServiceOrderEffects({ sessionIds: [result.sessionId] });
  flash(returnTo, "done", "Возврат оформлен");
}

export async function refundServiceOrderForm(
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  const session = await requireCapability("payments.refund");
  const returnTo = String(formData.get("return_to") ?? "/admin/payments");
  const orderId = String(formData.get("order_id") ?? "");
  const mode = String(formData.get("mode") ?? "full");
  const result =
    mode === "partial"
      ? await refundServiceOrder({
          orderId,
          actorUserId: session.user.id,
          mode: "partial",
          lastDay: String(formData.get("last_day") ?? ""),
        })
      : await refundServiceOrder({
          orderId,
          actorUserId: session.user.id,
          mode: "full",
        });
  if (!result.ok) return { status: "error", message: result.error };
  await applyServiceOrderEffects({ sessionIds: [result.sessionId] });
  flash(returnTo, "done", "Возврат оформлен");
}

export async function acceptStoragePaymentForm(formData: FormData) {
  const session = await requireCapability("payments.refund");
  const returnTo = String(formData.get("return_to") ?? "/admin/bikes");
  const method = onsiteMethod(formData);
  if (!method) flash(returnTo, "error", "Выберите способ оплаты");
  const result = await staffAcceptServicePayment({
    kind: "storage",
    userId: String(formData.get("user_id") ?? ""),
    month: String(formData.get("month") ?? ""),
    startDay: Number(formData.get("start_day")),
    bikeNote: String(formData.get("bike_note") ?? ""),
    method,
    actorUserId: session.user.id,
  });
  if (!result.ok) flash(returnTo, "error", result.error);
  await applyServiceOrderEffects();
  flash(returnTo, "done", "Оплата хранения принята");
}

export async function acceptRentalPaymentForm(formData: FormData) {
  const session = await requireCapability("payments.refund");
  const returnTo = String(formData.get("return_to") ?? "/admin/bikes");
  const method = onsiteMethod(formData);
  if (!method) flash(returnTo, "error", "Выберите способ оплаты");
  const result = await staffAcceptServicePayment({
    kind: "rental",
    userId: String(formData.get("user_id") ?? ""),
    sessionId: String(formData.get("session_id") ?? ""),
    method,
    actorUserId: session.user.id,
  });
  if (!result.ok) flash(returnTo, "error", result.error);
  await applyServiceOrderEffects({
    sessionIds: [String(formData.get("session_id") ?? "")],
  });
  flash(returnTo, "done", "Оплата аренды принята");
}

export async function updateBikeTariffForm(
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  const session = await requireCapability("payments.refund");
  const kind = String(formData.get("kind") ?? "");
  if (kind !== "storage" && kind !== "rental") {
    return { status: "error", message: "Неизвестный тариф" };
  }
  const enabled = formData.get("enabled") === "1";
  let rentalCapacity: number | null | undefined;
  if (kind === "rental") {
    const raw = String(formData.get("rental_capacity") ?? "").trim();
    rentalCapacity = raw === "" ? null : Number(raw);
  }
  const result = await updateServiceTariff({
    kind,
    enabled,
    rentalCapacity,
    actorUserId: session.user.id,
  });
  if (!result.ok) return { status: "error", message: result.error };
  return { status: "saved" };
}
