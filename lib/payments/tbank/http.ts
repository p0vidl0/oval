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

export async function postTbankApi(
  method: string,
  body: Record<string, unknown>,
  baseUrl: string,
): Promise<TbankApiResponse> {
  const url = `${baseUrl}/${method}`;
  const res = await getFetch()(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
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
