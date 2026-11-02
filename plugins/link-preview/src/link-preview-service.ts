import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import type { LinkPreview } from "@anypal/contracts/link-preview";

type Preview = LinkPreview;
const limit = 256 * 1024;

function publicAddress(address: string) {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}
function webUrl(input: string): URL {
  if (input.length > 4000) throw Error("URL too long");
  const url = new URL(input);
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    (!host.includes(".") && !host.includes(":")) ||
    (ipaddr.isValid(host) && !publicAddress(host))
  )
    throw Error("Public HTTP(S) URL required");
  url.hash = "";
  return url;
}

function text(value: string): string {
  const entities: Record<string, string> = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: " ",
  };
  return value
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (original, entity: string) => {
      if (entity[0] !== "#") return entities[entity.toLowerCase()] ?? original;
      const code =
        entity[1]?.toLowerCase() === "x"
          ? parseInt(entity.slice(2), 16)
          : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : original;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** Extract only passive metadata; never execute or return page markup. */
export function parseLinkPreview(html: string, address: string): Preview {
  const url = webUrl(address);
  const head = html
    .split(/<\/head\s*>/i)[0]!
    .replace(
      /<!--[^]*?-->|<script\b[^]*?<\/script\s*>|<style\b[^]*?<\/style\s*>/gi,
      "",
    );
  const meta = new Map<string, string>();
  for (const tag of head.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) ?? []) {
    const attributes = new Map<string, string>();
    for (const match of tag.matchAll(
      /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,
    ))
      attributes.set(
        match[1]!.toLowerCase(),
        text(match[2] ?? match[3] ?? match[4] ?? ""),
      );
    const key = (
      attributes.get("property") ?? attributes.get("name")
    )?.toLowerCase();
    if (key && !meta.has(key)) meta.set(key, attributes.get("content") ?? "");
  }
  let image: string | undefined;
  try {
    const value = meta.get("og:image") || meta.get("twitter:image");
    if (value) image = webUrl(new URL(value, url).href).href;
  } catch {
    /* Invalid/private image URLs simply have no cover. */
  }
  return {
    url: url.href,
    site: (
      meta.get("og:site_name") || url.hostname.replace(/^www\./, "")
    ).slice(0, 100),
    title: (
      meta.get("og:title") ||
      meta.get("twitter:title") ||
      text(head.match(/<title\b[^>]*>([^]*?)<\/title\s*>/i)?.[1] ?? "") ||
      url.hostname
    ).slice(0, 240),
    description: (
      meta.get("og:description") ||
      meta.get("twitter:description") ||
      meta.get("description") ||
      ""
    ).slice(0, 500),
    ...(image ? { image } : {}),
  };
}

async function assertPublic(url: URL) {
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ""), {
    all: true,
  });
  if (
    !addresses.length ||
    addresses.some(({ address }) => !publicAddress(address))
  )
    throw Error("Private address");
}

export class LinkPreviewService {
  private cache = new Map<
    string,
    { expires: number; task: Promise<Preview> }
  >();
  private active = 0;
  private readonly pending = new Set<Promise<Preview>>();
  constructor(
    private request: typeof fetch = (...args) => fetch(...args),
    private validate = assertPublic,
    private readonly signal = new AbortController().signal,
  ) {}

  get(input: string): Promise<Preview> {
    this.signal.throwIfAborted();
    const url = webUrl(input);
    const key = url.href;
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.task;
    if (this.active >= 4) return Promise.resolve(parseLinkPreview("", key));
    this.active++;
    const entry = {
      expires: Date.now() + 600_000,
      task: Promise.resolve(parseLinkPreview("", key)),
    };
    entry.task = this.load(url)
      .catch(() => {
        entry.expires = Date.now() + 60_000;
        return parseLinkPreview("", key);
      })
      .finally(() => {
        this.active--;
        this.pending.delete(entry.task);
      });
    this.pending.add(entry.task);
    if (this.cache.size >= 128)
      this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, entry);
    return entry.task;
  }

  async flush() {
    await Promise.allSettled([...this.pending]);
  }
  close() {
    this.cache.clear();
  }

  private async load(initial: URL): Promise<Preview> {
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(6000)]);
    let url = initial;
    for (let redirects = 0; redirects <= 4; redirects++) {
      await this.validate(url);
      signal.throwIfAborted();
      const response = await this.request(url.href, {
        signal,
        redirect: "manual",
        credentials: "omit",
        headers: { Accept: "text/html,application/xhtml+xml" },
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location) throw Error("Missing redirect");
        url = webUrl(new URL(location, url).href);
        continue;
      }
      if (
        !response.ok ||
        !/^(text\/html|application\/xhtml\+xml)\b/i.test(
          response.headers.get("content-type") ?? "",
        )
      ) {
        await response.body?.cancel();
        throw Error("Not a web page");
      }
      const reader = response.body?.getReader();
      if (!reader) throw Error("Empty response");
      const charset = response.headers
        .get("content-type")
        ?.match(/charset=["']?([^\s;"']+)/i)?.[1];
      let decoder: TextDecoder;
      try {
        decoder = new TextDecoder(charset);
      } catch {
        decoder = new TextDecoder();
      }
      let html = "",
        bytes = 0;
      try {
        while (bytes < limit) {
          const { done, value } = await reader.read();
          if (done) break;
          html += decoder.decode(value.subarray(0, limit - bytes), {
            stream: true,
          });
          bytes += value.length;
          if (/<\/head\s*>/i.test(html)) break;
        }
        html += decoder.decode();
      } finally {
        await reader.cancel();
      }
      return parseLinkPreview(html, url.href);
    }
    throw Error("Too many redirects");
  }
}
