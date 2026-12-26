import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { payments, paymentWebhookDeliveries } from "@/lib/db/schema";
import { applyTbankStatusToPayment } from "@/lib/payments/tbank/apply-bank-status";
import {
  getTbankPassword,
  getTbankTerminalKey,
} from "@/lib/payments/tbank/config";
import { parseTbankOrderId } from "@/lib/payments/tbank/order-id";
import {
  isStaleTbankProviderPayment,
  reverseStaleTbankCapture,
} from "@/lib/payments/tbank/stale-checkout";
import { verifyTbankToken } from "@/lib/payments/tbank/token";

function okResponse(): Response {
  return new Response("OK", {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

async function recordDelivery(
  deliveryKey: string,
  paymentId: string,
  payload: Record<string, unknown>,
) {
  try {
    await db.insert(paymentWebhookDeliveries).values({
      id: deliveryKey,
      provider: "tbank",
      paymentId,
      payload,
    });
  } catch {
    // уже вставлено
  }
}

export async function handleTbankPaymentNotification(
  body: Record<string, unknown>,
): Promise<Response> {
  const password = getTbankPassword();
  const terminalKey = getTbankTerminalKey();
  if (!password || !terminalKey) {
    return new Response("Service unavailable", { status: 503 });
  }
  if (body.TerminalKey !== terminalKey || !verifyTbankToken(body, password)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const providerPaymentId =
    body.PaymentId != null ? String(body.PaymentId) : "";
  const status = body.Status != null ? String(body.Status) : "";
  const orderId = body.OrderId != null ? String(body.OrderId) : "";
  const amount =
    typeof body.Amount === "number"
      ? body.Amount
      : typeof body.Amount === "string" && /^\d+$/.test(body.Amount)
        ? Number(body.Amount)
        : undefined;
  const bankReportedSuccess =
    body.Success === true || body.Success === "true"
      ? true
      : body.Success === false || body.Success === "false"
        ? false
        : undefined;

  if (!providerPaymentId || !status) {
    return okResponse();
  }

  const deliveryId = `${providerPaymentId}:${status}`;
  const deliveryKey = `tbank:${deliveryId}`;
  const existing = await db
    .select()
    .from(paymentWebhookDeliveries)
    .where(eq(paymentWebhookDeliveries.id, deliveryKey))
    .limit(1);
  if (existing[0]) {
    return okResponse();
  }

  let paymentId: string | undefined;
  if (orderId) {
    paymentId = parseTbankOrderId(orderId).paymentId;
  } else {
    const byExternal = await db
      .select()
      .from(payments)
      .where(eq(payments.externalId, providerPaymentId))
      .limit(1);
    paymentId = byExternal[0]?.id;
  }

  if (!paymentId) {
    console.warn("[tbank webhook] payment not found for order", orderId);
    return okResponse();
  }

  const payRows = await db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  const pay = payRows[0];
  if (!pay || pay.provider !== "tbank") {
    return okResponse();
  }

  const amountMismatch =
    amount !== undefined &&
    amount !== pay.amountCents &&
    status !== "PARTIAL_REFUNDED";
  const staleCapture = isStaleTbankProviderPayment(pay, providerPaymentId);
  const cancelledPaymentCapture =
    pay.status === "cancelled" && status === "CONFIRMED";

  if (
    status === "CONFIRMED" &&
    bankReportedSuccess !== false &&
    (amountMismatch || staleCapture || cancelledPaymentCapture)
  ) {
    console.warn(
      "[tbank webhook] stale or mismatched capture",
      paymentId,
      providerPaymentId,
      amount,
      pay.amountCents,
    );
    const reversed = await reverseStaleTbankCapture({
      providerPaymentId,
      amountCents: amount,
    });
    if (!reversed.ok) {
      return new Response("Retry", { status: 500 });
    }
    await recordDelivery(deliveryKey, paymentId, body);
    return okResponse();
  }

  if (staleCapture) {
    await recordDelivery(deliveryKey, paymentId, body);
    return okResponse();
  }

  if (amountMismatch) {
    console.warn(
      "[tbank webhook] amount mismatch",
      paymentId,
      amount,
      pay.amountCents,
    );
    return okResponse();
  }

  const applied = await applyTbankStatusToPayment(paymentId, status, {
    webhookDeliveryId: deliveryId,
    webhookPayload: body,
    providerPaymentId,
    bankReportedSuccess,
    bankAmount: amount,
  });
  if (!applied.ok) {
    console.warn("[tbank webhook] confirm failed", paymentId, applied.error);
    return new Response("Retry", { status: 500 });
  }

  const confirmHandledElsewhere =
    status === "CONFIRMED" && bankReportedSuccess !== false;
  if (!confirmHandledElsewhere) {
    await recordDelivery(deliveryKey, paymentId, body);
  }

  return okResponse();
}
