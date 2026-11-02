import { randomUUID } from "node:crypto";
interface StoreDocument {
  mainFrame: object;
  getURL(): string;
  isDestroyed(): boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
  ipc: { handle(channel: string, listener: (...args: any[]) => unknown): void };
  send(channel: string, ...args: unknown[]): void;
}
import type { WebPreviewState } from "@anypal/contracts";
import { z } from "zod";
import type { BrowserExtensionInfo } from "./browser-extensions";
import { BrowserExtensionInstallError } from "./browser-extension-errors";

type Prompt = NonNullable<WebPreviewState["extensionStorePrompt"]>;
type Extension = Pick<
  BrowserExtensionInfo,
  "id" | "name" | "version" | "enabled" | "permissions"
>;
interface StoreHost {
  assert(active?: boolean): void;
  list(): Promise<BrowserExtensionInfo[]>;
  install(
    id: string,
    signal: AbortSignal,
    approve: (manifest: Record<string, unknown>) => Promise<boolean>,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  enable(id: string): Promise<void>;
  changed(): void;
}
const idSchema = z.string().regex(/^[a-p]{32}$/);
const requestSchema = z.discriminatedUnion("method", [
  z
    .object({
      method: z.enum(["list", "version"]),
      value: z.undefined().optional(),
    })
    .strict(),
  z
    .object({
      method: z.enum(["status", "begin", "complete", "uninstall"]),
      value: z.object({ id: idSchema }).strict(),
    })
    .strict(),
  z
    .object({
      method: z.literal("enable"),
      value: z.object({ id: idSchema, enabled: z.literal(true) }).strict(),
    })
    .strict(),
]);

export function isChromeStoreUrl(value: string): boolean {
  try {
    return new URL(value).origin === "https://chromewebstore.google.com";
  } catch {
    return false;
  }
}
export function chromeStoreDetailId(value: string): string | undefined {
  if (!isChromeStoreUrl(value)) return;
  const parts = new URL(value).pathname.split("/").filter(Boolean);
  if (parts[0] !== "detail") return;
  return parts.slice(1).find((part) => /^[a-p]{32}$/.test(part));
}
function info(extension: Extension) {
  return {
    id: extension.id,
    name: extension.name,
    version: extension.version,
    enabled: extension.enabled,
    permissions: extension.permissions,
    installType: "normal",
    type: "extension",
    mayDisable: true,
  };
}

/** Store methods are document-bound, owner-scoped and have no general navigation/file API. */
export class PageChromeStore {
  prompt: Prompt | undefined;
  private gesture = 0;
  private document = new AbortController();
  private pendingPrompt: ((confirmed: boolean) => void) | undefined;
  private pending:
    | {
        id: string;
        url: string;
        controller: AbortController;
        complete(): void;
        task: Promise<void>;
      }
    | undefined;
  private requestWindow = { at: 0, calls: 0 };
  constructor(
    private contents: StoreDocument,
    private host: StoreHost,
  ) {
    contents.on("ipc-message", (event, channel) => {
      if (
        channel === "browser:store-gesture" &&
        event.senderFrame === contents.mainFrame &&
        isChromeStoreUrl(contents.getURL())
      )
        this.gesture = Date.now();
    });
    contents.ipc.handle("browser:chrome-store", async (event, raw: unknown) => {
      try {
        if (
          event.senderFrame !== contents.mainFrame ||
          !isChromeStoreUrl(event.senderFrame.url)
        )
          throw new Error("Store document required");
        return { ok: true, value: await this.call(raw) };
      } catch (error) {
        return {
          ok: false,
          error:
            error instanceof BrowserExtensionInstallError
              ? error.message
              : error instanceof Error && error.message === "User cancelled"
                ? "用户已取消。"
                : this.document.signal.aborted
                  ? "页面已离开，操作已取消。"
                  : "扩展操作未完成，请检查网络和扩展兼容性后重试。",
        };
      }
    });
    contents.on("did-start-navigation", (_event, _url, _inPlace, mainFrame) => {
      if (mainFrame) this.reset();
    });
    contents.on("destroyed", () => this.reset());
  }
  private assert(active = false) {
    this.host.assert(active);
    if (
      this.contents.isDestroyed() ||
      !isChromeStoreUrl(this.contents.getURL())
    )
      throw new Error("Store document required");
  }
  private assertDocument(signal: AbortSignal, url: string) {
    signal.throwIfAborted();
    this.assert(true);
    if (this.contents.getURL() !== url)
      throw new Error("Store document changed");
  }
  private reset() {
    this.document.abort();
    this.document = new AbortController();
    this.pending?.controller.abort();
    this.pending?.complete();
    this.pending = undefined;
    this.pendingPrompt?.(false);
    this.gesture = 0;
  }
  respond(token: string, confirmed: boolean): void {
    this.assert(true);
    if (this.prompt?.token !== token || !this.pendingPrompt)
      throw new Error("Store confirmation expired");
    this.pendingPrompt(confirmed);
  }
  private confirm(
    operation: Prompt["operation"],
    name: string,
    permissions: string[],
    signal: AbortSignal,
  ): Promise<boolean> {
    signal.throwIfAborted();
    if (this.pendingPrompt) throw new Error("Store confirmation pending");
    return new Promise((resolve) => {
      const finish = (confirmed: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        this.prompt = undefined;
        this.pendingPrompt = undefined;
        this.host.changed();
        resolve(confirmed);
      };
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, 90000);
      signal.addEventListener("abort", cancel, { once: true });
      this.pendingPrompt = finish;
      this.prompt = {
        token: randomUUID(),
        operation,
        name: name.slice(0, 200),
        permissions: permissions
          .slice(0, 100)
          .map((permission) => permission.slice(0, 500)),
      };
      this.host.changed();
    });
  }
  private consumeGesture(id: string) {
    this.assert(true);
    if (
      Date.now() - this.gesture > 5000 ||
      chromeStoreDetailId(this.contents.getURL()) !== id
    )
      throw new Error("Store user gesture required");
    this.gesture = 0;
  }
  async call(raw: unknown): Promise<unknown> {
    this.assert();
    if (Date.now() - this.requestWindow.at > 1000)
      this.requestWindow = { at: Date.now(), calls: 0 };
    if (++this.requestWindow.calls > 80)
      throw new Error("Store request limit exceeded");
    const request = requestSchema.parse(raw);
    const url = this.contents.getURL();
    const signal = this.document.signal;
    if (request.method === "version")
      return { version_number: process.versions.chrome ?? "0" };
    if (request.method === "list") return (await this.host.list()).map(info);
    const id = request.value!.id;
    if (request.method === "status") {
      if (this.pending?.id === id) return "installing";
      const extension = (await this.host.list()).find((item) => item.id === id);
      return extension
        ? extension.enabled
          ? "enabled"
          : "disabled"
        : "installable";
    }
    if (request.method === "complete") {
      this.assert(true);
      const pending = this.pending;
      if (!pending || pending.id !== id || pending.url !== url)
        throw new Error("Store install ticket expired");
      pending.complete();
      await pending.task;
      return;
    }
    this.consumeGesture(id);
    if (this.pending || this.pendingPrompt)
      throw new Error("Store operation pending");
    if (request.method === "begin") {
      let ready!: (value: string) => void;
      let failed!: (error: unknown) => void;
      const result = new Promise<string>((resolve, reject) => {
        ready = resolve;
        failed = reject;
      });
      let finish!: () => void;
      const completion = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const controller = new AbortController();
      const combined = AbortSignal.any([
        signal,
        controller.signal,
        AbortSignal.timeout(180000),
      ]);
      combined.addEventListener("abort", finish, { once: true });
      const pending = {
        id,
        url,
        controller,
        complete: finish,
        task: Promise.resolve(),
      };
      this.pending = pending;
      pending.task = this.host
        .install(id, combined, async (manifest) => {
          this.assertDocument(combined, url);
          const permissions = [
            ...(Array.isArray(manifest.permissions)
              ? manifest.permissions
              : []),
            ...(Array.isArray(manifest.host_permissions)
              ? manifest.host_permissions
              : []),
          ].filter((item): item is string => typeof item === "string");
          if (
            permissions.length > 100 ||
            permissions.some((permission) => permission.length > 500)
          )
            throw new Error("Invalid extension permissions");
          const approved = await this.confirm(
            "install",
            String(manifest.name ?? "扩展"),
            permissions,
            combined,
          );
          this.assertDocument(combined, url);
          if (!approved) {
            if (this.pending === pending) this.pending = undefined;
            ready("user_cancelled");
            return false;
          }
          ready("");
          await completion;
          this.assertDocument(combined, url);
          return true;
        })
        .then(async () => {
          this.assertDocument(combined, url);
          const extension = (await this.host.list()).find(
            (item) => item.id === id,
          );
          if (extension) this.emit("installed", info(extension));
        })
        .catch((error: unknown) => {
          failed(error);
          throw error;
        })
        .finally(() => {
          if (this.pending === pending) this.pending = undefined;
          combined.removeEventListener("abort", finish);
          this.host.changed();
        });
      void pending.task.catch(() => {});
      return result;
    }
    const extension = (await this.host.list()).find((item) => item.id === id);
    this.assertDocument(signal, url);
    if (!extension) throw new Error("Extension unavailable");
    const operation = request.method === "uninstall" ? "uninstall" : "enable";
    const approved = await this.confirm(
      operation,
      extension.name,
      extension.permissions,
      signal,
    );
    this.assertDocument(signal, url);
    if (!approved) throw new Error("User cancelled");
    if (operation === "uninstall") {
      await this.host.remove(id);
      this.emit("uninstalled", id);
    } else {
      await this.host.enable(id);
      this.emit("enabled", info({ ...extension, enabled: true }));
    }
    this.host.changed();
  }
  emit(name: string, value: unknown) {
    if (
      !this.contents.isDestroyed() &&
      isChromeStoreUrl(this.contents.getURL())
    )
      this.contents.send("browser:store-changed", name, value);
  }
}
