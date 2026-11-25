import type { HTTPResponse, Page } from "puppeteer-core";
import { abortable, webUrl } from "@yomni/plugin-sdk";
import type { SearchResponse } from "./engines";
import type { EngineId } from "./search-engines";

type AdditionalEngine = Exclude<EngineId, "bing" | "duckduckgo">;
const pages = {
  brave: {
    address: "https://search.brave.com/search",
    query: "q",
    rows: ".result-wrapper",
    link: 'a[href^="http"]',
    title: ".title",
    snippet: ".generic-snippet",
  },
  yahoo: {
    address: "https://search.yahoo.com/search",
    query: "p",
    rows: "#web .algo",
    link: ".compTitle a[href]",
    title: "h3",
    snippet: ".compText",
  },
  google: {
    address: "https://www.google.com/search",
    query: "q",
    rows: "div.MjjYud, div.g",
    link: "div.yuRUbf a[href], a:has(h3)",
    title: "h3",
    snippet: ".VwiC3b, [data-sncf], .aCOpRe",
  },
  startpage: {
    address: "https://www.startpage.com/sp/search",
    query: "query",
    rows: "div.result",
    link: "a.result-title[href]",
    title: "h2.wgl-title",
    snippet: "p.description",
  },
  seznam: {
    address: "https://search.seznam.cz/",
    query: "q",
    rows: 'a[data-e-a="heading"]',
    link: 'a[data-e-a="heading"]',
    title: "",
    snippet: "[data-e-b-n]",
  },
  yep: {
    address: "https://yep.com/web",
    query: "q",
    rows: "article",
    link: 'a[data-part="title"][href]',
    title: "",
    snippet: 'p[data-part="description"]',
  },
};

type PageSelection = {
  engine: AdditionalEngine;
  limit: number;
  wait: boolean;
  page: (typeof pages)[AdditionalEngine];
};

function extract({ engine, limit, wait, page }: PageSelection) {
  const text = (document.body?.innerText ?? "").slice(0, 12000);
  const challenge =
    /\/(sorry|blocked)(?:[./]|$)/i.test(location.pathname) ||
    !!document.querySelector(
      '#challenge-form,#captcha,#b_captcha,.anomaly-modal,iframe[src*="captcha"]',
    ) ||
    /^(just a moment|verify.*human|security check|access denied)/i.test(
      document.title.trim(),
    ) ||
    /unusual traffic from your computer network|verify that you are human/i.test(
      text,
    );
  const empty =
    !!document.querySelector(".no-results,.no-results__message,#no-results") ||
    /no (search )?results (found|for)|did not match any documents|没有找到.*结果|nenašli jsme/i.test(
      text,
    );
  const rows: { title: string; url: string; snippet: string }[] = [];
  if (!challenge) {
    const clean = (value: string | null | undefined, max: number) =>
      (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
    for (const row of Array.from(document.querySelectorAll(page.rows)).slice(
      0,
      100,
    )) {
      if (rows.length >= limit * 2) break;
      if (
        row.matches("[data-ad], .ad, .ad-result") ||
        row.closest("#tads,#bottomads,#ads")
      )
        continue;
      const link = (
        row.matches(page.link) ? row : row.querySelector(page.link)
      ) as HTMLAnchorElement | null;
      if (!link?.href) continue;
      const heading = page.title ? row.querySelector(page.title) : link;
      const title = clean(heading?.textContent || link.textContent, 300);
      if (!title) continue;
      let block = row;
      if (engine === "seznam") {
        for (let level = 0; level < 6 && block.parentElement; level++) {
          if (block.querySelector('a[data-e-a="reference"]')) break;
          block = block.parentElement;
        }
      }
      rows.push({
        title,
        url: link.href.slice(0, 4000),
        snippet: clean(block.querySelector(page.snippet)?.textContent, 1200),
      });
    }
  }
  if (wait && !rows.length && !empty && !challenge) return false;
  return { rows, challenge, empty };
}

function googleRedirect(url: URL) {
  return url.origin === "https://www.google.com" && url.pathname === "/goto";
}

async function resolveGoogleLinks(
  page: Page,
  raw: string[],
  signal: AbortSignal,
) {
  const links = raw.filter((item) => {
    const url = URL.parse(item);
    return url && googleRedirect(url);
  });
  const destinations = new Map<string, string>();
  if (!links.length) return destinations;
  const pending = new Set(links);
  const response = (reply: HTTPResponse) => {
    const location = reply.headers().location;
    if (
      reply.status() >= 300 &&
      reply.status() < 400 &&
      location &&
      pending.has(reply.url())
    ) {
      destinations.set(reply.url(), location);
    }
  };
  page.on("response", response);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  try {
    await abortable(
      page.evaluate(
        async (urls) => {
          await Promise.allSettled(
            urls.map((url) =>
              fetch(url, {
                credentials: "omit",
                redirect: "manual",
                signal: AbortSignal.timeout(1300),
              }),
            ),
          );
        },
        [...pending],
      ),
      deadline,
    );
  } catch {
    signal.throwIfAborted();
  } finally {
    page.off("response", response);
  }
  return destinations;
}

function destination(
  engine: AdditionalEngine,
  raw: string,
  redirects: ReadonlyMap<string, string>,
) {
  try {
    const url = new URL(raw);
    if (
      engine === "startpage" &&
      /(^|\.)startpage\.com$/.test(url.hostname) &&
      url.pathname === "/clev"
    )
      return undefined;
    if (engine === "google" && url.hostname === "www.google.com") {
      if (googleRedirect(url))
        return webUrl(redirects.get(url.href) ?? "").href;
      if (url.pathname === "/url")
        return webUrl(
          url.searchParams.get("url") ?? url.searchParams.get("q") ?? "",
        ).href;
    }
    if (engine === "yahoo" && url.hostname === "r.search.yahoo.com") {
      const link = url.pathname.match(/\/RU=([^/]+)/)?.[1];
      if (link) return webUrl(decodeURIComponent(link)).href;
    }
    return webUrl(url.href).href;
  } catch {
    return undefined;
  }
}

export async function searchAdditionalEngine(
  page: Page,
  engine: AdditionalEngine,
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<SearchResponse> {
  const spec = pages[engine];
  const url = new URL(spec.address);
  url.searchParams.set(spec.query, query);
  const response = await page.goto(url.href, {
    waitUntil: "domcontentloaded",
    timeout: 0,
  });
  const args = { engine, limit, page: spec, wait: true };
  let snapshot: ReturnType<typeof extract>;
  try {
    const ready = await page.waitForFunction(
      extract,
      { polling: "mutation", timeout: 5000, signal },
      args,
    );
    try {
      snapshot = await ready.jsonValue();
    } finally {
      await ready.dispose();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    snapshot = false;
  }
  snapshot ||= await page.evaluate(extract, { ...args, wait: false });
  if (!snapshot) throw new Error("Search page snapshot could not be read");
  if (!snapshot.challenge && response && response.status() >= 400)
    throw new Error(`HTTP_${response.status()}`);
  const redirects =
    engine === "google"
      ? await resolveGoogleLinks(
          page,
          snapshot.rows.map(({ url }) => url),
          signal,
        )
      : new Map<string, string>();
  const seen = new Set<string>();
  const results = snapshot.rows
    .flatMap((row) => {
      const url = destination(engine, row.url, redirects);
      if (!url || seen.has(url)) return [];
      seen.add(url);
      return [{ ...row, url, source: new URL(url).hostname }];
    })
    .slice(0, limit);
  signal.throwIfAborted();
  return {
    query,
    engine,
    status: snapshot.challenge
      ? "challenge"
      : results.length
        ? "ok"
        : snapshot.empty
          ? "no_results"
          : "layout_changed",
    results,
    contentTrust: "untrusted",
  };
}
