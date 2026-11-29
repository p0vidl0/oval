"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { user } from "@/lib/db/schema";
import { ensurePaymentForRegistration } from "@/lib/payments/checkout";
import { isTbankPaymentProvider } from "@/lib/payments/config";
import { paymentPurpose } from "@/lib/payments/purpose";
import { startTbankCheckout } from "@/lib/payments/tbank/start-checkout";

function normalizePhone(raw: string): string | undefined {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return undefined;
  return digits;
}

function normalizeEmail(raw: string): string | undefined {
  const v = raw.trim();
  if (!v.includes("@")) return undefined;
  return v;
}

export async function beginOnlinePaymentAction(formData: FormData): Promise<{
  ok: boolean;
  paymentUrl?: string;
  error?: string;
}> {
  const session = await getServerSession();
  if (!session) {
    redirect("/login");
  }
  const registrationId = String(formData.get("registration_id") ?? "");
  const receiptContactRaw = String(
    formData.get("receipt_contact") ?? "",
  ).trim();

  const checkout = await ensurePaymentForRegistration(
    registrationId,
    session.user.id,
  );
  if (!checkout.ok || !checkout.payment) {
    return {
      ok: false,
      error: !checkout.ok ? checkout.error : "Запись недоступна",
    };
  }

  if (!isTbankPaymentProvider()) {
    return { ok: false, error: "Онлайн-оплата не настроена" };
  }

  const users = await db
    .select({ email: user.email, phoneNumber: user.phoneNumber })
    .from(user)
    .where(eq(user.id, session.user.id))
    .limit(1);
  const profile = users[0];
  let email = profile?.email ?? undefined;
  let phone = profile?.phoneNumber ?? undefined;

  if (!email && !phone && receiptContactRaw) {
    const asEmail = normalizeEmail(receiptContactRaw);
    const asPhone = normalizePhone(receiptContactRaw);
    if (asEmail) email = asEmail;
    else if (asPhone) phone = asPhone;
    else {
      return {
        ok: false,
        error: "Укажите email или телефон для чека",
      };
    }
  }

  if (!email && !phone) {
    return {
      ok: false,
      error: "Укажите email или телефон для чека",
    };
  }

  const started = await startTbankCheckout({
    paymentId: checkout.payment.id,
    purpose: paymentPurpose({
      kind: "training",
      registrationId,
      session: checkout.session,
    }),
    amountCents: checkout.payment.amountCents,
    receiptContact: { email, phone },
  });
  if (!started.ok) {
    return { ok: false, error: started.error };
  }
  return { ok: true, paymentUrl: started.paymentUrl };
}
