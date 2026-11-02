import type { PageAnnotations } from "./page-annotations";
import { browserCookies } from "./page-cookies";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ToolContext,
  WebPageCommand,
  WebPageInfo,
} from "@anypal/contracts";
import type {
  SurfaceService,
  Surface,
} from "../plugin-surfaces/surface-service";
import type { WebContents } from "electron";
import { webUrl } from "./policy";
import { realpath, stat, readFile } from "@anypal/plugin-sdk/workspace-fs";
import {
  relative,
  isAbsolute,
  isRemotePath,
  resolve,
  basename,
} from "@anypal/plugin-sdk/workspace-path";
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
    private annotations?: PageAnnotations,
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
      log.push({ level, message });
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
    const signal = context.signal;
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
        case "annotation-capture": {
          if (!this.annotations)
            throw new Error("Browser annotation capture unavailable");
          await this.annotations.refreshCapture(wc, command.token);
          const capture = this.annotations.take(wc, command.token);
          if (!capture) throw new Error("Browser annotation expired");
          const saved = this.annotations.save(
            wc,
            command.token,
            command.comment,
          );
          if (!saved || wc.getURL() !== saved.url)
            throw new Error("Browser annotation expired");
          const { screenshot: _screenshot, ...annotation } = saved;
          return {
            pageId: entry.id,
            annotation,
            image: new Uint8Array(capture.image),
          };
        }
        case "annotation-validate": {
          const saved = this.annotations
            ?.state(wc)
            ?.comments.find((item) => item.id === command.id);
          if (
            !saved ||
            saved.token !== command.token ||
            saved.url !== command.url ||
            wc.getURL() !== command.url
          )
            throw new Error("Browser annotation expired");
          return { current: true };
        }
        case "annotation-edit":
          return { changed: !!this.annotations?.edit(wc, command.id) };
        case "annotation-remove":
          return { changed: !!this.annotations?.remove(wc, command.id) };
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
          const value: unknown = await wc.executeJavaScript(
            command.expression,
            true,
          );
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
            if (!context.workspacePath || !Array.isArray(command.params?.files))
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
                !info.isFile()
              )
                throw new Error("Upload must be a workspace file");
              if (!isRemotePath(path)) files.push(path);
              else {
                let directory = this.uploads.get(wc);
                if (!directory) {
                  directory = {
                    path: await mkdtemp(join(tmpdir(), "pal-browser-upload-")),
                    count: 0,
                  };
                  this.uploads.set(wc, directory);
                }
                const bytes = await readFile(path);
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
