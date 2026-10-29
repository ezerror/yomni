import type { ChannelKind } from "./types";

function parseProxy(input: unknown): { url: string; credentials?: string } {
  if (typeof input !== "string") throw new Error();
  const url = new URL(input.trim());
  if (!["http:", "https:"].includes(url.protocol)) throw new Error();
  // accountProxy decodes userinfo when constructing Proxy-Authorization. Check
  // validity here, but preserve its encoded representation to avoid decoding
  // literal percent signs or password separators twice during migration.
  decodeURIComponent(url.username);
  decodeURIComponent(url.password);
  const credentials =
    url.username || url.password
      ? `${url.username}:${url.password}`
      : undefined;
  url.username = "";
  url.password = "";
  return { url: url.toString(), credentials };
}

/** Normalize one input before merging saved secrets, so new URL auth can win. */
export function normalizeProxyCredentials(
  kind: ChannelKind,
  fields: Readonly<Record<string, unknown>>,
  options: { preserveInvalid?: boolean } = {},
): Record<string, unknown> {
  const next = { ...fields };
  if (kind !== "telegram" && kind !== "discord") return next;
  if (typeof next.http_proxy_auth === "string")
    next.http_proxy_auth = next.http_proxy_auth.trim();
  if (next.http_proxy === undefined) return next;
  if (typeof next.http_proxy === "string" && !next.http_proxy.trim()) {
    next.http_proxy = "";
    return next;
  }
  try {
    const proxy = parseProxy(next.http_proxy);
    next.http_proxy = proxy.url;
    if (!next.http_proxy_auth && proxy.credentials)
      next.http_proxy_auth = proxy.credentials;
    return next;
  } catch {
    // Legacy invalid values stay encrypted and backend-only until edited. The
    // frontend must use safeProxyUrl, never fall back to the original input.
    if (options.preserveInvalid) return next;
    throw new Error("Enter a valid HTTP or HTTPS proxy URL.");
  }
}

/** Fail closed at the public snapshot boundary, including malformed legacy data. */
export function safeProxyUrl(input: unknown): string {
  if (typeof input === "string" && !input.trim()) return "";
  try {
    return parseProxy(input).url;
  } catch {
    return "";
  }
}
