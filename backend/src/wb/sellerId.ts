export function readWbSellerId(token: string): string | undefined {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return undefined;
  }

  if (!payload || typeof payload !== "object" || !("sid" in payload)) return undefined;
  const sid = payload.sid;
  if (typeof sid === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sid)) {
    return sid.toLowerCase();
  }
  return undefined;
}
