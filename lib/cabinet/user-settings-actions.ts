"use server";

import { revalidatePath } from "next/cache";
import { getServerSession } from "@/lib/auth/session";
import { setBikeRentalOfferEnabled } from "@/lib/user-settings/queries";

export type BikeRentalOfferFormState =
  | { status: "idle" }
  | { status: "saved" }
  | { status: "error"; message: string };

export async function toggleBikeRentalOffer(
  _prev: BikeRentalOfferFormState,
  formData: FormData,
): Promise<BikeRentalOfferFormState> {
  const session = await getServerSession();
  if (!session) return { status: "error", message: "Войдите заново" };
  const raw = String(formData.get("enabled") ?? "");
  if (raw !== "0" && raw !== "1") {
    return { status: "error", message: "Некорректное значение" };
  }
  await setBikeRentalOfferEnabled(session.user.id, raw === "1");
  revalidatePath("/cabinet");
  revalidatePath("/", "layout");
  return { status: "saved" };
}
