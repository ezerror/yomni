import { expect, it } from "vitest";
import { BrowserDriver } from "@yomni/plugin-sdk/browser";
import { searchAdditionalEngine } from "../src/additional-engines";
import { selectedEngines } from "../src/search-engines";
import { searchConfiguredEngines } from "../src/search";
import type { SearchResponse, SearchResult } from "../src/engines";

it("defaults to Bing and Startpage while preserving explicit engine choices", () => {
  expect(selectedEngines({})).toEqual(["bing", "startpage"]);
  expect(
    selectedEngines({ searchEngine: "default", searchEngines: "" }),
  ).toEqual(["bing", "startpage"]);
  expect(selectedEngines({ searchEngine: "bing" })).toEqual(["bing"]);
  expect(selectedEngines({ searchEngine: "duckduckgo" })).toEqual([
    "duckduckgo",
  ]);
  expect(
    selectedEngines({
      searchEngine: "bing",
      searchEngines: "google,yep,google,unknown",
    }),
  ).toEqual(["google", "yep"]);
});

it("merges independent results, keeps provenance and ranks after blocking", async () => {
  const hit = (title: string, url: string): SearchResult => ({
    title,
    url,
    source: new URL(url).host,
    snippet: "",
  });
  const replies: Partial<Record<SearchResponse["engine"], SearchResult[]>> = {
    bing: [
      hit("TypeScript overview", "https://example.com/"),
      hit("noUncheckedIndexedAccess", "https://example.net/ts"),
      hit("noUncheckedIndexedAccess", "https://blocked.example/ts"),
    ],
    google: [
      hit(
        "noUncheckedIndexedAccess",
        "https://example.net/ts?utm_source=google#option",
      ),
    ],
  };
  const result = await searchConfiguredEngines(
    "TypeScript noUncheckedIndexedAccess",
    3,
    ["bing", "brave", "google"],
    [/blocked\.example/],
    async (engine) => {
      if (engine === "brave") throw new Error("Unavailable");
      return {
        query: "TypeScript noUncheckedIndexedAccess",
        engine,
        status: "ok",
        results: replies[engine] ?? [],
        contentTrust: "untrusted",
      };
    },
    () => {},
  );
  expect(result.status).toBe("ok");
  expect(result.results.map(({ url }) => url)).toEqual([
    "https://example.net/ts",
    "https://example.com/",
  ]);
  expect(result.results[0]?.engines).toEqual(["bing", "google"]);
  expect(result.outcomes).toContainEqual({ engine: "brave", status: "error" });
});

it.runIf(process.env.YOMNI_SYSTEM_BROWSER === "1")(
  "extracts the six additional engines in a real browser",
  async () => {
    const driver = new BrowserDriver();
    const signal = AbortSignal.timeout(15_000);
    const link = '<a href="https://example.com/article">Official docs</a>';
    const markup = {
      brave: `<div class="result-wrapper">${link}<div class="generic-snippet">Details</div></div>`,
      google:
        '<div class="MjjYud"><div class="yuRUbf"><a href="https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Farticle"><h3>Official docs</h3></a></div></div>',
      yahoo: `<div id="web"><div class="algo"><div class="compTitle">${link}</div></div></div>`,
      startpage:
        '<div class="result"><a class="result-title" href="https://www.startpage.com/clev?event=click">Tracking link</a></div>' +
        '<div class="result"><a class="result-title" href="https://example.com/article">Official docs</a></div>',
      seznam:
        '<div><a data-e-a="heading" href="https://example.com/article">Official docs</a><a data-e-a="reference">example.com</a></div>',
      yep: '<article><a data-part="title" href="https://example.com/article">Official docs</a></article>',
    };
    try {
      await driver.withPage("", signal, async (page) => {
        const goto = page.goto;
        try {
          for (const engine of Object.keys(markup) as (keyof typeof markup)[]) {
            page.goto = async () => {
              await page.setContent(markup[engine]);
              return null;
            };
            const result = await searchAdditionalEngine(
              page,
              engine,
              "Official docs",
              5,
              signal,
            );
            expect(result).toMatchObject({
              engine,
              status: "ok",
              results: [
                { title: "Official docs", url: "https://example.com/article" },
              ],
            });
          }
        } finally {
          page.goto = goto;
        }
      });
    } finally {
      await driver.close();
    }
  },
  20_000,
);
