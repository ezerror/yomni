import { randomUUID } from "node:crypto";
import { BrowserWindow, protocol } from "electron";
import { z } from "zod";
import type {
  SandboxPreviewInput,
  SandboxPreviewResult,
  ToolContext,
} from "@anypal/contracts";

const cdn =
  "https://cdnjs.cloudflare.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com https://fonts.googleapis.com https://fonts.gstatic.com https://fonts.bunny.net";
const csp = `default-src 'none'; script-src 'unsafe-inline' ${cdn}; style-src 'unsafe-inline' ${cdn}; img-src data: blob: ${cdn}; font-src data: ${cdn}; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-forms`;
const htmlSchema = z.string().max(2 * 1024 * 1024);

/** Generic native sandbox transport. No skills, file paths or model tools live here. */
export class SandboxDocuments {
  private documents = new Map<
    string,
    { html: string; lease: string; sender: number }
  >();
  private owners = new Set<number>();
  private gestures = new Map<
    number,
    {
      url?: string | undefined;
      point?: { x: number; y: number };
      expires: number;
    }
  >();
  private previews = 0;
  constructor() {
    protocol.handle("pal-sandbox-document", (request) => {
      const doc =
        request.method === "GET" ? this.documents.get(request.url) : undefined;
      return new Response(doc?.html ?? "Document unavailable", {
        status: doc ? 200 : 404,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": csp,
        },
      });
    });
  }
  private create(html: string, lease: string, sender: number) {
    htmlSchema.parse(html);
    if (
      [...this.documents.values()].filter((doc) => doc.sender === sender)
        .length >= 64
    )
      throw new Error("Too many open sandbox documents");
    const url = `pal-sandbox-document://${randomUUID()}/index.html`;
    this.documents.set(url, { html, lease, sender });
    return { url };
  }
  open(sender: Electron.WebContents, lease: string, html: unknown) {
    if (!this.owners.has(sender.id)) {
      this.owners.add(sender.id);
      sender.on("before-mouse-event", (_event, input) => {
        if (
          input.type === "mouseUp" &&
          Number.isFinite(input.x) &&
          Number.isFinite(input.y)
        )
          this.gestures.set(sender.id, {
            point: { x: input.x, y: input.y },
            expires: Date.now() + 1000,
          });
      });
      sender.on("input-event", (_event, input) => {
        if (input.type === "keyDown" || input.type === "rawKeyDown")
          this.gestures.set(sender.id, {
            url: sender.focusedFrame?.url,
            expires: Date.now() + 1000,
          });
      });
      const clear = () => {
        this.gestures.delete(sender.id);
        for (const [url, doc] of this.documents)
          if (doc.sender === sender.id) this.documents.delete(url);
      };
      sender.on("blur", () => this.gestures.delete(sender.id));
      sender.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) clear();
      });
      sender.on("will-frame-navigate", (navigation) => {
        if (
          navigation.initiator?.url.startsWith("pal-sandbox-document:") &&
          navigation.url !== navigation.frame?.url
        )
          navigation.preventDefault();
      });
      sender.once("destroyed", () => {
        clear();
        this.owners.delete(sender.id);
      });
    }
    return this.create(htmlSchema.parse(html), lease, sender.id);
  }
  release(lease: string, url?: string) {
    for (const [key, doc] of this.documents)
      if (doc.lease === lease && (!url || key === url))
        this.documents.delete(key);
  }
  consume(sender: number, lease: string, raw: unknown) {
    const { url, bounds } = z
      .object({
        url: z.string().max(200),
        bounds: z
          .object({
            x: z.number().finite(),
            y: z.number().finite(),
            width: z.number().finite().positive(),
            height: z.number().finite().positive(),
          })
          .strict(),
      })
      .strict()
      .parse(raw);
    const doc = this.documents.get(url),
      gesture = this.gestures.get(sender);
    if (
      doc?.lease !== lease ||
      doc.sender !== sender ||
      !gesture ||
      gesture.expires < Date.now()
    )
      return false;
    const point = gesture.point;
    const matches = point
      ? point.x >= bounds.x &&
        point.x < bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y < bounds.y + bounds.height
      : gesture.url === url;
    if (!matches) return false;
    this.gestures.delete(sender);
    return true;
  }
  async preview(
    raw: SandboxPreviewInput,
    context: ToolContext,
  ): Promise<SandboxPreviewResult> {
    const input = z
      .object({
        html: htmlSchema,
        width: z.number().int().min(320).max(1200),
        appearance: z.enum(["light", "dark"]),
        waitMs: z.number().int().min(0).max(500),
        inspect: z.string().max(30000),
        actions: z.array(z.string().max(10000)).max(8),
      })
      .strict()
      .parse(raw);
    if (this.previews >= 2)
      throw new Error(
        "Preview capacity reached; retry after the active preview finishes",
      );
    this.previews++;
    const lease = randomUUID();
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    const timeout = setTimeout(
      () => controller.abort(new Error("Document preview timed out")),
      10000,
    );
    let window: BrowserWindow | undefined;
    let abort: (() => void) | undefined;
    try {
      signal.throwIfAborted();
      window = new BrowserWindow({
        show: false,
        backgroundColor: input.appearance === "dark" ? "#17191d" : "#ffffff",
        width: input.width,
        height: 600,
        useContentSize: true,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
      const win = window;
      abort = () => {
        if (!win.isDestroyed()) win.destroy();
      };
      signal.addEventListener("abort", abort, { once: true });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (event) => event.preventDefault());
      const { url } = this.create(input.html, lease, win.webContents.id);
      const errors: string[] = [];
      win.webContents.on("console-message", (_event, level, message) => {
        if (level >= 2 && errors.length < 20)
          errors.push(message.slice(0, 2000));
      });
      await win.loadURL(url);
      const settle = () =>
        win.webContents.executeJavaScript(
          `new Promise(resolve=>setTimeout(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)),${input.waitMs}))`,
        );
      const inspect = () =>
        win.webContents.executeJavaScript(input.inspect) as Promise<unknown>;
      await settle();
      const beforeActions = input.actions.length ? await inspect() : undefined;
      const actions: { error?: string }[] = [];
      for (const script of input.actions) {
        signal.throwIfAborted();
        try {
          await win.webContents.executeJavaScript(script);
          actions.push({});
          await settle();
        } catch (error) {
          actions.push({ error: String(error).slice(0, 1000) });
          break;
        }
      }
      const height = Number(
        await win.webContents.executeJavaScript(
          "Math.ceil(document.body.getBoundingClientRect().height)",
        ),
      );
      win.setContentSize(input.width, Math.min(2000, Math.max(80, height)));
      await settle();
      const diagnostics = await inspect();
      const screenshot = await win.webContents.capturePage();
      signal.throwIfAborted();
      return {
        height,
        diagnostics,
        ...(beforeActions !== undefined ? { beforeActions } : {}),
        actions,
        errors,
        images: [
          {
            mimeType: "image/png",
            data: screenshot.toPNG().toString("base64"),
          },
        ],
      };
    } finally {
      clearTimeout(timeout);
      this.previews--;
      if (abort) signal.removeEventListener("abort", abort);
      this.release(lease);
      if (window && !window.isDestroyed()) window.destroy();
    }
  }
}
