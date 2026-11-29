import {
  getTbankApiBaseUrl,
  getTbankPassword,
  getTbankTerminalKey,
} from "@/lib/payments/tbank/config";
import { postTbankApi } from "@/lib/payments/tbank/http";
import { formatTbankOrderId } from "@/lib/payments/tbank/order-id";
import {
  buildTbankReceipt,
  type ReceiptContact,
} from "@/lib/payments/tbank/receipt";
import { signTbankRequest } from "@/lib/payments/tbank/token";
import { absoluteSiteUrl } from "@/lib/site/public-origin";

function redirectDueDate(): string {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const hh = pad(Math.floor(abs / 60));
  const mm = pad(abs % 60);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${hh}:${mm}`;
}

function requireCredentials() {
  const terminalKey = getTbankTerminalKey();
  const password = getTbankPassword();
  if (!terminalKey || !password) {
    throw new Error("Т-Банк не настроен: TBANK_TERMINAL_KEY и TBANK_PASSWORD");
  }
  return { terminalKey, password };
}

export type TbankInitResult =
  | {
      ok: true;
      paymentId: string;
      paymentUrl: string;
      orderId: string;
      status: string;
    }
  | { ok: false; error: string };

export async function tbankInit(params: {
  paymentId: string;
  attempt: number;
  amountCents: number;
  description: string;
  returnPath: string;
  receiptContact: ReceiptContact;
  itemName: string;
}): Promise<TbankInitResult> {
  const { terminalKey, password } = requireCredentials();
  const orderId = formatTbankOrderId(params.paymentId, params.attempt);
  const notificationUrl = absoluteSiteUrl("/api/webhooks/payment/tbank");
  const returnUrl = absoluteSiteUrl(params.returnPath);

  const body: Record<string, unknown> = {
    TerminalKey: terminalKey,
    Amount: params.amountCents,
    OrderId: orderId,
    Description: params.description.slice(0, 140),
    PayType: "O",
    NotificationURL: notificationUrl,
    SuccessURL: returnUrl,
    FailURL: returnUrl,
    RedirectDueDate: redirectDueDate(),
    Receipt: buildTbankReceipt({
      itemName: params.itemName,
      amountCents: params.amountCents,
      contact: params.receiptContact,
    }),
  };
  body.Token = signTbankRequest(body, password);

  try {
    const res = await postTbankApi("Init", body, getTbankApiBaseUrl());
    if (!res.Success || !res.PaymentId || !res.PaymentURL) {
      return {
        ok: false,
        error: res.Message || res.Details || `Код ${res.ErrorCode}`,
      };
    }
    return {
      ok: true,
      paymentId: String(res.PaymentId),
      paymentUrl: res.PaymentURL,
      orderId,
      status: res.Status ?? "NEW",
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Ошибка Init",
    };
  }
}

export async function tbankGetState(providerPaymentId: string): Promise<{
  ok: boolean;
  status?: string;
  amount?: number;
  error?: string;
}> {
  const { terminalKey, password } = requireCredentials();
  const body: Record<string, unknown> = {
    TerminalKey: terminalKey,
    PaymentId: providerPaymentId,
  };
  body.Token = signTbankRequest(body, password);
  try {
    const res = await postTbankApi("GetState", body, getTbankApiBaseUrl());
    if (!res.Success) {
      return { ok: false, error: res.Message || res.ErrorCode };
    }
    return {
      ok: true,
      status: res.Status,
      amount: res.Amount,
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Ошибка GetState",
    };
  }
}

export type TbankCancelResult =
  | { ok: true; status?: string; alreadyRefunded?: boolean }
  | { ok: false; error: string };

export async function tbankCancel(
  providerPaymentId: string,
  options?: {
    amountCents?: number;
    receipt?: Record<string, unknown>;
  },
): Promise<TbankCancelResult> {
  const { terminalKey, password } = requireCredentials();
  const body: Record<string, unknown> = {
    TerminalKey: terminalKey,
    PaymentId: providerPaymentId,
  };
  if (options?.amountCents != null) {
    body.Amount = options.amountCents;
    if (options.receipt) body.Receipt = options.receipt;
  }
  body.Token = signTbankRequest(body, password);
  try {
    const res = await postTbankApi("Cancel", body, getTbankApiBaseUrl());
    if (res.Success) {
      return { ok: true, status: res.Status };
    }
    const msg = (res.Message || res.Details || "").toLowerCase();
    if (
      res.ErrorCode === "8" ||
      msg.includes("уже") ||
      msg.includes("already") ||
      msg.includes("возврат")
    ) {
      return { ok: true, alreadyRefunded: true, status: res.Status };
    }
    return { ok: false, error: res.Message || `Код ${res.ErrorCode}` };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Ошибка Cancel",
    };
  }
}
