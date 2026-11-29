"use server";

import { redirect } from "next/navigation";
import { applyServiceOrderEffects } from "@/lib/app/effects";
import { getServerSession } from "@/lib/auth/session";
import { latestStorageBikeNote } from "@/lib/bike-services/queries";
import {
  cancelServiceOrder,
  createRentalOrder,
  createStorageOrder,
  updateStorageBikeNote,
} from "@/lib/bike-services/service";
import { safeInternalPath } from "@/lib/site/safe-internal-path";

export type ServiceOrderFormState =
  | { status: "idle" }
  | { status: "error"; message: string };

export type BikeNoteFormState =
  | { status: "idle" }
  | { status: "saved" }
  | { status: "error"; message: string };

export async function createStorageOrderFromDialog(
  _prev: ServiceOrderFormState,
  formData: FormData,
): Promise<ServiceOrderFormState> {
  const session = await getServerSession();
  if (!session) return { status: "error", message: "Войдите заново" };
  const result = await placeStorageOrder(session.user.id, formData);
  if (!result.ok) return { status: "error", message: result.error };
  await applyServiceOrderEffects();
  redirect(`/cabinet/pay/service/${result.orderId}`);
}

/** Следующий месяц целиком: диалога нет, ошибка возвращает в кабинет. */
export async function createStorageOrderForm(formData: FormData) {
  const session = await getServerSession();
  if (!session) redirect("/login?next=/cabinet");
  const result = await placeStorageOrder(session.user.id, formData);
  if (!result.ok) redirect(cabinetError(result.error));
  await applyServiceOrderEffects();
  redirect(`/cabinet/pay/service/${result.orderId}`);
}

export async function createRentalOrderForm(formData: FormData) {
  const returnTo = safeInternalPath(
    String(formData.get("return_to") ?? "/cabinet"),
  );
  const session = await getServerSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(returnTo)}`);
  const sessionId = String(formData.get("session_id") ?? "").trim();
  if (!sessionId) redirect(pageError(returnTo, "Тренировка не найдена"));
  const result = await createRentalOrder({
    userId: session.user.id,
    sessionId,
  });
  if (!result.ok) redirect(pageError(returnTo, result.error));
  await applyServiceOrderEffects({ sessionIds: [sessionId] });
  redirect(`/cabinet/pay/service/${result.orderId}`);
}

export async function cancelServiceOrderForm(formData: FormData) {
  const returnTo = safeInternalPath(
    String(formData.get("return_to") ?? "/cabinet"),
  );
  const session = await getServerSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(returnTo)}`);
  const orderId = String(formData.get("order_id") ?? "").trim();
  const result = await cancelServiceOrder({
    orderId,
    actorUserId: session.user.id,
    viewer: "participant",
    source: "user",
  });
  if (!result.ok) redirect(pageError(returnTo, result.error));
  await applyServiceOrderEffects({ sessionIds: [result.sessionId] });
  redirect(returnTo);
}

export async function updateBikeNoteAction(
  _prev: BikeNoteFormState,
  formData: FormData,
): Promise<BikeNoteFormState> {
  const session = await getServerSession();
  if (!session) return { status: "error", message: "Войдите заново" };
  const result = await updateStorageBikeNote({
    userId: session.user.id,
    bikeNote: String(formData.get("bike_note") ?? ""),
  });
  if (!result.ok) return { status: "error", message: result.error };
  await applyServiceOrderEffects();
  return { status: "saved" };
}

async function placeStorageOrder(userId: string, formData: FormData) {
  const month = String(formData.get("month") ?? "").trim();
  const startDay = Number(formData.get("start_day"));
  if (!month || !Number.isInteger(startDay)) {
    return { ok: false as const, error: "Выберите период" };
  }
  // Поле есть в диалоге. Кнопка следующего месяца его не шлёт — берём пометку
  // с уже открытого заказа, велосипед тот же.
  const bikeNote = formData.has("bike_note")
    ? String(formData.get("bike_note") ?? "")
    : await latestStorageBikeNote(userId);
  return createStorageOrder({ userId, month, startDay, bikeNote });
}

function cabinetError(message: string): string {
  return pageError("/cabinet", message);
}

function pageError(path: string, message: string): string {
  const url = new URL(safeInternalPath(path), "https://internal.invalid");
  url.searchParams.set("error", message);
  return `${url.pathname}${url.search}`;
}
