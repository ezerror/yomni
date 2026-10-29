import {
  fetch as undiciFetch,
  FormData as UndiciFormData,
  type RequestInit as UndiciRequestInit,
} from "undici";
import type {
  ChannelAccount,
  ChannelAdapterHost,
  ChannelAttachment,
} from "../types";

export type Json = Record<string, any>;
export function object(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
}
export function field(account: ChannelAccount, ...keys: string[]): string {
  for (const key of keys) {
    const value = account.fields[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}
export function required(account: ChannelAccount, ...keys: string[]): string {
  const value = field(account, ...keys);
  if (!value) throw new Error(`Enter ${keys[0]} and reconnect.`);
  return value;
}
export function adapterScope(host: ChannelAdapterHost) {
  const controller = new AbortController();
  const abort = () => controller.abort(host.signal.reason);
  host.signal.addEventListener("abort", abort, { once: true });
  if (host.signal.aborted) abort();
  return {
    signal: controller.signal,
    stop() {
      host.signal.removeEventListener("abort", abort);
      controller.abort();
    },
    report(error: unknown) {
      if (!controller.signal.aborted) {
        console.warn("Channel transport failed", error);
        host.status(
          "error",
          "Connection failed. Check the account settings and reconnect.",
        );
      }
    },
  };
}
function channelFetch(url: string, init: RequestInit) {
  const dispatcher = (
    init as RequestInit & Pick<UndiciRequestInit, "dispatcher">
  ).dispatcher;
  // The host's global fetch can use Electron net.fetch, which ignores Undici's
  // dispatcher. Explicit account proxies own this request's transport; ordinary
  // requests must keep the host's default proxy behavior.
  if (!dispatcher) return fetch(url, init);
  const options = { ...init } as unknown as UndiciRequestInit;
  // Node's built-in FormData and the package's FormData have distinct brands.
  // Copy entries for multipart encoding instead of sending "[object FormData]".
  if (init.body instanceof FormData) {
    const form = new UndiciFormData();
    for (const [key, value] of init.body) {
      if (typeof value === "string") form.append(key, value);
      else form.append(key, value, value.name);
    }
    options.body = form;
  }
  return undiciFetch(url, options);
}
export async function requestJson(
  url: string,
  signal: AbortSignal,
  init: RequestInit = {},
): Promise<Json> {
  const response = await channelFetch(url, {
    ...init,
    signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
  });
  if (!response.ok)
    throw new Error(`Platform request failed (${response.status}).`);
  if (response.status === 204) return {};
  const data = object(await response.json());
  if (
    ["code", "errcode", "retcode"].some(
      (key) => data[key] !== undefined && data[key] !== 0 && data[key] !== "0",
    )
  ) {
    throw new Error(
      "The platform rejected this request. Check account credentials and permissions.",
    );
  }
  return data;
}
export function jsonBody(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}
export async function attachmentBytes(
  attachment: ChannelAttachment,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (attachment.data) return attachment.data;
  if (!attachment.url)
    throw new Error("The attachment has no readable content.");
  return downloadBytes(attachment.url, signal);
}
export async function downloadBytes(
  url: string,
  signal: AbortSignal,
  headers?: HeadersInit,
  init: RequestInit = {},
  maxBytes = 50 * 1024 * 1024,
): Promise<Uint8Array> {
  const response = await channelFetch(url, {
    ...init,
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  });
  if (!response.ok)
    throw new Error(`Attachment download failed (${response.status}).`);
  const limitError = () =>
    new Error(
      `Attachment exceeds the ${maxBytes / (1024 * 1024)} MB channel limit.`,
    );
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw limitError();
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The attachment response is empty.");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > maxBytes) throw limitError();
      parts.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}
export function splitText(text: string, limit: number): string[] {
  const chunks: string[] = [];
  let chunk = "";
  for (const character of text) {
    if (chunk.length + character.length > limit && chunk) {
      chunks.push(chunk);
      chunk = "";
    }
    chunk += character;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}
export function splitUtf8(text: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let chunk = "",
    size = 0;
  for (const character of text) {
    const bytes = Buffer.byteLength(character);
    if (size + bytes > maxBytes && chunk) {
      chunks.push(chunk);
      chunk = "";
      size = 0;
    }
    chunk += character;
    size += bytes;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}
export function blob(
  bytes: Uint8Array,
  mime = "application/octet-stream",
): Blob {
  return new Blob([Uint8Array.from(bytes)], { type: mime });
}
