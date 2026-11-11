export interface DriverResult {
  content?: { type: string; text?: string; data?: string; mimeType?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  [key: string]: unknown;
}
export function resultData(result: DriverResult): Record<string, unknown> {
  if (result.structuredContent) return result.structuredContent;
  for (const part of result.content ?? []) {
    if (part.type !== "text" || !part.text) continue;
    try { const data = JSON.parse(part.text); if (data && typeof data === "object" && !Array.isArray(data)) return data; } catch { /* Plain text is a valid MCP result. */ }
  }
  return {};
}
/** Yomni extracts `images` before serializing text; don't bury screenshots in an MCP envelope. */
export function normalizeResult(result: DriverResult) {
  const images = (result.content ?? []).filter((c) => c.type === "image").map((c) => {
    if (!c.data || !["image/png", "image/jpeg", "image/webp"].includes(c.mimeType ?? "") || c.data.length > 16 * 1024 * 1024) throw new Error("INVALID_DRIVER_IMAGE");
    return { data: c.data, mimeType: c.mimeType! };
  });
  const data = resultData(result);
  const text = Object.keys(data).length ? undefined : (result.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
  return { isError: result.isError === true, contentTrust: "untrusted", data, ...(text ? { text } : {}), ...(images.length ? { images } : {}) };
}
