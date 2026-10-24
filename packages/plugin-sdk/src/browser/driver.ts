import type { Browser, BrowserContext, Page } from "puppeteer-core";
import { abortable } from "../abort";
import { browserEgress } from "./egress";
import { browserExecutable } from "./discovery";

export type LaunchBrowser = (
  path: string,
  signal: AbortSignal,
) => Promise<Browser>;
const launch: LaunchBrowser = async (executablePath, signal) => {
  // Lazy dependency: missing automation never prevents app startup or plugin settings.
  const { default: puppeteer } = await import("puppeteer-core");
  return puppeteer.launch({
    executablePath,
    browser: "chrome",
    headless: true,
    pipe: true,
    args: [
      "--disable-quic",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
    timeout: 15000,
    protocolTimeout: 15000,
    signal,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
};

/** One active operation and at most eight admitted operations per plugin instance.
 * Each operation gets a fresh incognito context; only the empty process is reused. */
export class BrowserDriver {
  private browser: Browser | undefined;
  private path = "";
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly lifetime = new AbortController();
  constructor(
    private readonly launcher: LaunchBrowser = launch,
    private readonly resolvePath = browserExecutable,
  ) {}
  async withPage<T>(
    path: string,
    signal: AbortSignal,
    task: (page: Page) => Promise<T>,
    options: {
      trace?: (phase: string, details?: Record<string, unknown>) => void;
      dynamic?: boolean;
      proxy?: string;
      blocked?: readonly RegExp[];
    } = {},
  ): Promise<T> {
    signal.throwIfAborted();
    this.lifetime.signal.throwIfAborted();
    if (this.pending >= 8) throw new Error("BROWSER_BUSY: queue limit reached");
    options.trace?.("queued", { pending: this.pending });
    this.pending++;
    clearTimeout(this.idle);
    const combined = AbortSignal.any([signal, this.lifetime.signal]);
    const work = this.queue.then(async () => {
      combined.throwIfAborted();
      options.trace?.("browser.resolve");
      const executable = await this.resolvePath(path);
      options.trace?.("browser.resolved", { executable });
      combined.throwIfAborted();
      if (this.browser && (!this.browser.connected || this.path !== executable))
        await this.closeBrowser();
      if (!this.browser) {
        options.trace?.("browser.launch");
        this.browser = await this.launcher(executable, this.lifetime.signal);
        this.path = executable;
      }
      let context: BrowserContext | undefined;
      let egress: Awaited<ReturnType<typeof browserEgress>> | undefined;
      const abort = () => {
        void context?.close().catch(() => {});
      };
      combined.addEventListener("abort", abort, { once: true });
      try {
        combined.throwIfAborted();
        if (options.dynamic)
          egress = await browserEgress(
            combined,
            options.proxy,
            options.blocked,
            options.trace,
          );
        context = await this.browser.createBrowserContext({
          ...(egress
            ? { proxyServer: egress.url, proxyBypassList: ["<-loopback>"] }
            : {}),
          downloadBehavior: { policy: "deny" },
        });
        combined.throwIfAborted();
        const page = await context.newPage();
        combined.throwIfAborted();
        options.trace?.("page.created");
        if (options.dynamic)
          await page.setUserAgent(
            (await this.browser.userAgent()).replace(
              "HeadlessChrome/",
              "Chrome/",
            ),
          );
        page.on("requestfailed", (request) => {
          if (request.isNavigationRequest())
            options.trace?.("navigation.request-failed", {
              error: request.failure()?.errorText,
            });
        });
        await page.setJavaScriptEnabled(!!options.dynamic);
        await page.setRequestInterception(true);
        // Content is supplied by the pinned, bounded HTTP reader. No page subrequests.
        page.on("request", (request) => {
          void (
            options.dynamic && /^(https?:|data:|blob:)/.test(request.url())
              ? request.continue()
              : request.abort()
          ).catch(() => {});
        });
        page.on("dialog", (dialog) => {
          void dialog.dismiss().catch(() => {});
        });
        page.on("popup", (popup) => {
          void popup?.close().catch(() => {});
        });
        return await task(page);
      } finally {
        combined.removeEventListener("abort", abort);
        await context?.close().catch(() => {});
        egress?.close();
        options.trace?.("page.closed");
      }
    });
    this.queue = work
      .catch(() => {})
      .finally(() => {
        this.pending--;
        if (!this.pending && !this.lifetime.signal.aborted) {
          this.idle = setTimeout(() => {
            this.queue = this.queue.then(() => this.closeBrowser());
          }, 30000);
          this.idle.unref();
        }
      });
    // Queued cancellation returns promptly; the queued job later observes the same signal.
    return abortable(work, combined);
  }
  async close() {
    clearTimeout(this.idle);
    this.lifetime.abort(new Error("PLUGIN_DEACTIVATED"));
    await this.closeBrowser();
    await this.queue;
    await this.closeBrowser();
  }
  private async closeBrowser() {
    const browser = this.browser;
    this.browser = undefined;
    if (!browser) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        browser.close(),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            browser.process()?.kill();
            resolve();
          }, 2000);
        }),
      ]);
    } catch {
      browser.process()?.kill();
    } finally {
      clearTimeout(timer);
    }
  }
}
