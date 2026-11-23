import { createHash } from "node:crypto";

/** Скаляры корневого JSON для подписи Token (вложенные объекты не участвуют). */
export function tokenPayloadFromRoot(
  body: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "Token") continue;
    if (value === null || value === undefined) continue;
    if (typeof value === "object") continue;
    if (typeof value === "boolean") {
      out[key] = value ? "true" : "false";
    } else {
      out[key] = String(value);
    }
  }
  return out;
}

export function buildTbankToken(
  params: Record<string, string>,
  password: string,
): string {
  const withPassword: Record<string, string> = {
    ...params,
    Password: password,
  };
  const concatenated = Object.keys(withPassword)
    .sort()
    .map((k) => withPassword[k] ?? "")
    .join("");
  return createHash("sha256").update(concatenated).digest("hex");
}

export function signTbankRequest(
  body: Record<string, unknown>,
  password: string,
): string {
  return buildTbankToken(tokenPayloadFromRoot(body), password);
}

export function verifyTbankToken(
  body: Record<string, unknown>,
  password: string,
): boolean {
  const token = body.Token;
  if (typeof token !== "string" || !token) return false;
  const expected = signTbankRequest(body, password);
  return token.toLowerCase() === expected.toLowerCase();
}
