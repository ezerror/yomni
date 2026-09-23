import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { gunzip, inflate, brotliDecompress } from "node:zlib";
import { promisify } from "node:util";
import ipaddr from "ipaddr.js";
import { abortable } from "./abort";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_DECODED = 4 * 1024 * 1024;
export function publicAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}
export function webUrl(input: string): URL {
  if (input.length > 4000) throw new Error("URL_TOO_LONG");
  const url = new URL(input);
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    (!host.includes(".") && !host.includes(":")) ||
    (ipaddr.isValid(host) && !publicAddress(host))
  )
    throw new Error("URL_BLOCKED: only public HTTP(S) pages are allowed");
  url.hash = "";
  return url;
}
export interface WebDocument {
  url: string;
  html: string;
  status: number;
  bytes: number;
}
export async function readWeb(
  input: string,
  signal: AbortSignal,
): Promise<WebDocument> {
  let url = webUrl(input);
  for (let redirects = 0; redirects <= 5; redirects++) {
    signal.throwIfAborted();
    const addresses = await abortable(
      lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true }),
      signal,
    );
    if (
      !addresses.length ||
      addresses.some((entry) => !publicAddress(entry.address))
    )
      throw new Error("ADDRESS_BLOCKED: private/reserved network destination");
    const address = addresses[0]!;
    // Pin the validated IP in the actual socket lookup: a second DNS lookup would allow rebinding.
    const response = await new Promise<{
      status: number;
      location?: string;
      type: string;
      encoding: string;
      body: Buffer;
    }>((resolve, reject) => {
      const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
        url,
        {
          method: "GET",
          family: address.family,
          signal,
          agent: false,
          headers: {
            "User-Agent": "Mozilla/5.0 Modera-WebSearch/0.1",
            Accept: "text/html,application/xhtml+xml,text/plain",
            "Accept-Encoding": "gzip, deflate, br",
          },
          lookup: (_host, _options, callback) =>
            callback(null, address.address, address.family),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(status)) {
            res.destroy();
            resolve({
              status,
              ...(res.headers.location
                ? { location: res.headers.location }
                : {}),
              type: "",
              encoding: "",
              body: Buffer.alloc(0),
            });
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BYTES) res.destroy(new Error("RESPONSE_TOO_LARGE"));
            else chunks.push(chunk);
          });
          res.on("error", reject);
          res.on("end", () =>
            resolve({
              status,
              type: String(res.headers["content-type"] ?? ""),
              encoding: String(res.headers["content-encoding"] ?? "identity"),
              body: Buffer.concat(chunks),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (!response.location || redirects === 5)
        throw new Error("REDIRECT_LIMIT_OR_MISSING_LOCATION");
      url = webUrl(new URL(response.location, url).href);
      continue;
    }
    if (response.status === 403 || response.status === 429)
      throw new Error(
        "ACCESS_BLOCKED: access denied or rate limited; do not bypass",
      );
    if (response.status < 200 || response.status >= 300)
      throw new Error(`HTTP_ERROR: ${response.status}`);
    if (
      !/^(text\/(html|plain)|application\/xhtml\+xml)(;|$)/i.test(response.type)
    )
      throw new Error("UNSUPPORTED_CONTENT: HTML and plain text only");
    let body = response.body;
    const decompress = {
      gzip: promisify(gunzip),
      deflate: promisify(inflate),
      br: promisify(brotliDecompress),
    }[response.encoding];
    if (decompress)
      body = await abortable(
        decompress(body, { maxOutputLength: MAX_DECODED }),
        signal,
      );
    else if (response.encoding !== "identity")
      throw new Error("UNSUPPORTED_ENCODING");
    if (body.length > MAX_DECODED)
      throw new Error("DECODED_RESPONSE_TOO_LARGE");
    const charset =
      /charset=["']?([^\s;"']+)/i.exec(response.type)?.[1] ?? "utf-8";
    const text = new TextDecoder(charset).decode(body);
    const html = /^text\/plain/i.test(response.type)
      ? `<pre>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>`
      : text;
    signal.throwIfAborted();
    return { url: url.href, html, status: response.status, bytes: body.length };
  }
  throw new Error("REDIRECT_LIMIT");
}
