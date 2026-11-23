type TbankFetch = typeof fetch;

let tbankFetchOverride: TbankFetch | null = null;

export function setTbankFetchForTests(fetchFn: TbankFetch | null): void {
  tbankFetchOverride = fetchFn;
}

function getFetch(): TbankFetch {
  return tbankFetchOverride ?? fetch;
}

export type TbankApiResponse = {
  Success: boolean;
  ErrorCode: string;
  Message?: string;
  Details?: string;
  PaymentId?: string;
  PaymentURL?: string;
  Status?: string;
  OrderId?: string;
  Amount?: number;
};

function formatTbankFetchError(
  method: string,
  url: string,
  error: unknown,
): string {
  const err = error instanceof Error ? error : new Error(String(error));
  const cause =
    err.cause instanceof Error
      ? err.cause.message
      : typeof err.cause === "string"
        ? err.cause
        : undefined;
  console.error("[tbank] request failed", {
    method,
    url,
    message: err.message,
    cause,
  });
  if (err.message === "fetch failed") {
    return cause
      ? `Не удалось связаться с Т-Банком: ${cause}`
      : "Не удалось связаться с Т-Банком. Проверьте исходящий HTTPS с сервера на securepay.tinkoff.ru";
  }
  return err.message || `Ошибка запроса ${method}`;
}

export async function postTbankApi(
  method: string,
  body: Record<string, unknown>,
  baseUrl: string,
): Promise<TbankApiResponse> {
  const url = `${baseUrl}/${method}`;
  let res: Response;
  try {
    res = await getFetch()(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(formatTbankFetchError(method, url, error));
  }
  let json: TbankApiResponse;
  try {
    json = (await res.json()) as TbankApiResponse;
  } catch {
    throw new Error(`Т-Банк: не удалось разобрать ответ ${method}`);
  }
  if (!res.ok) {
    throw new Error(json.Message || `Т-Банк: HTTP ${res.status} на ${method}`);
  }
  return json;
}
