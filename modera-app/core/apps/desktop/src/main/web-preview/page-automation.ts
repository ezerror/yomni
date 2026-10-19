import { browserCookies } from "./page-cookies";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ToolContext,
  WebPageCommand,
  WebPageInfo,
} from "@modera/contracts";
import type {
  SurfaceService,
  Surface,
} from "../plugin-surfaces/surface-service";
import type { WebContents } from "electron";
import { webUrl } from "./policy";
import { realpath, stat, readFile } from "@modera/plugin-sdk/workspace-fs";
import {
  relative,
  isAbsolute,
  isRemotePath,
  resolve,
  basename,
} from "@modera/plugin-sdk/workspace-path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

/** Generic backend capability; tools and selector semantics remain in the plugin. */
export class PageAutomation<
  Page extends Pick<Surface, "id" | "request"> & {
    view: { getVisible(): boolean };
  } = Surface,
> {
  private uploads = new WeakMap<WebContents, { path: string; count: number }>();
  private logs = new WeakMap<
    WebContents,
    { level: number; message: string }[]
  >();
  constructor(
    private surfaces: Omit<
      Pick<
        SurfaceService,
        | "pageScope"
        | "pageTab"
        | "openPage"
        | "openPluginPanel"
        | "currentPageContext"
      >,
      "pageScope" | "pageTab"
    > & {
      pageScope(owner: string, context: ToolContext): Promise<Page[]>;
      pageTab(page: Page, close: boolean): void;
    },
    private contents: (surface: Page) => WebContents | Promise<WebContents>,
    private pages?: {
      list(owners: Page[]): Page[];
      active(page: Page): boolean;
      create(
        owners: Page[],
        command: Extract<WebPageCommand, { type: "create" }>,
      ): Page | undefined;
      tab(page: Page, close: boolean): void;
    },
  ) {}
  observe(contents: WebContents) {
    const clearUploads = () => {
      const directory = this.uploads.get(contents);
      this.uploads.delete(contents);
      if (directory) void rm(directory.path, { recursive: true, force: true });
    };
    contents.on("did-navigate", clearUploads);
    contents.once("destroyed", clearUploads);
    const log: { level: number; message: string }[] = [];
    this.logs.set(contents, log);
    contents.on("console-message", (event) => {
      const { message } = event;
      const level = { debug: 0, info: 1, warning: 2, error: 3 }[event.level];
      log.push({ level, message: message.slice(0, 1500) });
      if (log.length > 100) log.shift();
    });
  }
  async execute(
    owner: string,
    command: WebPageCommand,
    context: ToolContext,
  ): Promise<unknown> {
    if (command.type === "create" && !context.sessionId) {
      const current = await this.surfaces.currentPageContext(context);
      if (!current) {
        await this.surfaces.openPluginPanel(
          owner,
          context,
          command.panel,
          command.resource,
        );
        return { opened: true };
      }
      context = current;
    }
    const signal = AbortSignal.any([
      context.signal,
      AbortSignal.timeout(30000),
    ]);
    const owners = () => this.surfaces.pageScope(owner, { ...context, signal });
    const scope = async () => {
      const entries = await owners();
      return this.pages ? this.pages.list(entries) : entries;
    };
    let entries = await scope();
    const info = async (entry: Page): Promise<WebPageInfo> => {
      const wc = await this.contents(entry);
      return {
        instanceId: entry.id,
        title: /^https?:/.test(wc.getURL()) ? wc.getTitle() : "",
        url: /^https?:/.test(wc.getURL()) ? wc.getURL() : "",
        loading: wc.isLoading(),
        active: this.pages ? this.pages.active(entry) : entry.view.getVisible(),
      };
    };
    if (command.type === "list") return Promise.all(entries.map(info));
    if (command.type === "create") {
      const initialUrl = command.url ? webUrl(command.url) : "";
      if (entries.length >= 6)
        throw new Error("Browser page limit reached (6)");
      const internal = this.pages?.create(await owners(), command);
      if (internal) return info(internal);
      await this.surfaces.openPage(
        owner,
        context,
        command.panel,
        command.resource,
      );
      while (true) {
        signal.throwIfAborted();
        entries = await scope();
        const created = entries.find(
          (entry) =>
            "resource" in entry.request &&
            entry.request.resource === command.resource,
        );
        if (created) {
          if (initialUrl)
            void Promise.resolve(this.contents(created))
              .then((wc) => wc.loadURL(initialUrl))
              .catch(() => {});
          return info(created);
        }
        await delay(100, undefined, { signal });
      }
    }
    const entry = command.instanceId
      ? entries.find((item) => item.id === command.instanceId)
      : (entries.find((item) =>
          this.pages ? this.pages.active(item) : item.view.getVisible(),
        ) ?? entries.at(-1));
    if (!entry)
      throw new Error(
        "Browser page unavailable. Open this conversation and use create/list first.",
      );
    const wc = await this.contents(entry);
    const run = async () => {
      switch (command.type) {
        case "focus":
          if (this.pages) this.pages.tab(entry, false);
          else this.surfaces.pageTab(entry, false);
          break;
        case "close":
          if (this.pages) this.pages.tab(entry, true);
          else this.surfaces.pageTab(entry, true);
          return { closed: entry.id };
        case "navigate":
          await wc.loadURL(webUrl(command.url));
          break;
        case "back":
          if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
          break;
        case "forward":
          if (wc.navigationHistory.canGoForward())
            wc.navigationHistory.goForward();
          break;
        case "cookies":
        case "cookieDelete":
          return {
            ...(await info(entry)),
            ...(await browserCookies(wc.session.cookies, command)),
          };
        case "console":
          return this.logs.get(wc) ?? [];
        case "capture": {
          const image = await wc.capturePage();
          const size = image.getSize();
          const resized =
            size.width > 1280 ? image.resize({ width: 1280 }) : image;
          return {
            mimeType: "image/jpeg",
            data: resized.toJPEG(75).toString("base64"),
            ...(await info(entry)),
          };
        }
        case "evaluate": {
          if (command.expression.length > 100000)
            throw new Error("Script too large");
          const value: unknown = await wc.executeJavaScript(
            command.expression,
            true,
          );
          if (JSON.stringify(value ?? null).length > 100000)
            throw new Error("Page result too large; narrow the query");
          return value;
        }
        case "insertText":
          await wc.insertText(command.text);
          break;
        case "input":
          wc.sendInputEvent(
            command.event as unknown as
              | Electron.MouseInputEvent
              | Electron.MouseWheelInputEvent
              | Electron.KeyboardInputEvent,
          );
          break;
        case "cdp": {
          if (
            ![
              "DOM.getDocument",
              "DOM.querySelector",
              "DOM.setFileInputFiles",
              "Accessibility.getFullAXTree",
            ].includes(command.method)
          )
            throw new Error("CDP method unavailable");
          let params = command.params;
          if (command.method === "DOM.setFileInputFiles") {
            if (
              !context.workspacePath ||
              !Array.isArray(command.params?.files) ||
              command.params.files.length > 10
            )
              throw new Error("Workspace files required");
            const root = await realpath(context.workspacePath);
            const files: string[] = [];
            for (const file of command.params.files) {
              const path = await realpath(
                isRemotePath(root) ? resolve(root, String(file)) : String(file),
              );
              const rel = relative(root, path);
              const info = await stat(path);
              if (
                isAbsolute(rel) ||
                rel === ".." ||
                rel.startsWith("../") ||
                rel.startsWith("..\\") ||
                !info.isFile() ||
                info.size > 10 * 1024 * 1024
              )
                throw new Error("Upload must be a workspace file up to 10 MiB");
              if (!isRemotePath(path)) files.push(path);
              else {
                let directory = this.uploads.get(wc);
                if (!directory) {
                  directory = {
                    path: await mkdtemp(
                      join(tmpdir(), "modera-browser-upload-"),
                    ),
                    count: 0,
                  };
                  this.uploads.set(wc, directory);
                }
                if (directory.count >= 20)
                  throw new Error(
                    "Remote browser upload limit reached; reload the page to clear staged files",
                  );
                const bytes = await readFile(path);
                if (bytes.length > 10 * 1024 * 1024)
                  throw new Error("Upload exceeds 10 MiB");
                const staged = join(
                  directory.path,
                  `${randomUUID()}-${basename(path).replace(/[^a-zA-Z0-9._-]/g, "_")}`,
                );
                await writeFile(staged, bytes, { flag: "wx", mode: 0o600 });
                directory.count++;
                files.push(staged);
              }
            }
            params = { ...command.params, files };
          }
          const attached = wc.debugger.isAttached();
          if (!attached) wc.debugger.attach("1.3");
          // Keep one CDP session for the page lifetime: DOM node IDs belong to this session.
          return await wc.debugger.sendCommand(command.method, params);
        }
      }
      return info(entry);
    };
    let abort: () => void = () => {};
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_resolve, reject) => {
          abort = () => {
            if (!wc.isDestroyed()) wc.stop();
            reject(signal.reason);
          };
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        }),
      ]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
}
