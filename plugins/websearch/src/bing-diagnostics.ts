import { createHash } from "node:crypto";
import type { HTTPResponse, Page } from "puppeteer-core";
import type { Trace } from "./diagnostics";

// Temporary investigation: observe Chromium's network events and the returned page.
export async function observeBingSearch(page: Page, trace: Trace) {
  const session = await page.createCDPSession();
  const requests = new Set<string>();
  const responses = new Map<string, string>();
  session.on("Network.requestWillBeSent", (event) => {
    const url = new URL(event.request.url);
    if (!/(^|\.)bing\.com$/.test(url.hostname) || url.pathname !== "/search")
      return;
    requests.add(event.requestId);
    trace("bing.network.request", {
      requestId: event.requestId,
      url: event.request.url,
      method: event.request.method,
      parameters: [...url.searchParams],
      redirect: event.redirectResponse
        ? {
            url: event.redirectResponse.url,
            status: event.redirectResponse.status,
          }
        : undefined,
    });
  });
  session.on("Network.requestWillBeSentExtraInfo", (event) => {
    if (!requests.has(event.requestId)) return;
    // Only protocol path and language/UA headers; omit cookies and credentials.
    trace("bing.network.headers", {
      requestId: event.requestId,
      headers: Object.fromEntries(
        Object.entries(event.headers).filter(([name]) =>
          [":path", ":authority", "accept-language", "user-agent"].includes(
            name.toLowerCase(),
          ),
        ),
      ),
    });
  });
  session.on("Network.responseReceived", (event) => {
    if (!requests.has(event.requestId)) return;
    responses.set(event.requestId, event.response.url);
    trace("bing.network.response", {
      requestId: event.requestId,
      url: event.response.url,
      status: event.response.status,
      fromDiskCache: event.response.fromDiskCache,
      fromServiceWorker: event.response.fromServiceWorker,
    });
  });
  await session.send("Network.enable");
  return {
    async snapshot(response: HTTPResponse | null) {
      if (response) {
        const finalResponse = [...responses]
          .reverse()
          .find(([, url]) => url === page.url());
        const document = finalResponse
          ? session
              .send("Network.getResponseBody", { requestId: finalResponse[0] })
              .then(({ body, base64Encoded }) =>
                base64Encoded
                  ? Buffer.from(body, "base64").toString("utf8")
                  : body,
              )
          : response.text();
        await document
          .then((html) =>
            trace("bing.response.document", {
              url: finalResponse?.[1] ?? response.url(),
              sha256: createHash("sha256").update(html).digest("hex"),
              title: html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1],
              searchInput: html.match(
                /<(?:input|textarea)\b[^>]*\bid=["']sb_form_q["'][^>]*>(?:[^<]*<\/textarea>)?/i,
              )?.[0],
            }),
          )
          .catch((error: unknown) =>
            trace("bing.response.document.failed", {
              url: response.url(),
              error: String(error),
            }),
          );
      }
      trace(
        "bing.page.snapshot",
        await page.evaluate(() => ({
          url: location.href,
          title: document.title,
          searchBox: document.querySelector<
            HTMLInputElement | HTMLTextAreaElement
          >("#sb_form_q")?.value,
          language: navigator.language,
          text: document
            .querySelector("#b_results")
            ?.textContent?.slice(0, 3000),
          results: Array.from(
            document.querySelectorAll("#b_results li.b_algo h2 a"),
          )
            .slice(0, 10)
            .map((link) => ({
              title: link.textContent,
              url: link.getAttribute("href"),
            })),
        })),
      );
    },
    close: () => session.detach(),
  };
}
