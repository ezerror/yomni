import { EventEmitter } from "node:events";
import { join } from "node:path";
import { yomni } from "@yomni/plugin-sdk";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { ToolContext } from "@yomni/contracts/agent";
import { networkFetch } from "@yomni/plugin-sdk/network-transport";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";
import type {
  BrowserExtensionNativePort,
  NativeBrowserExtension,
} from "@yomni/contracts";
import { BrowserExtensions } from "./browser-extensions";
import { PageChromeStore } from "./store-document";

type Host = PluginContext & DesktopPluginCapabilities;
export class BrowserExtensionActions {
  private readonly manager: BrowserExtensions;
  private readonly documents = new Map<
    string,
    {
      document: EventEmitter & { url: string; destroyed: boolean };
      store: PageChromeStore;
    }
  >();
  constructor(private readonly host: Host) {
    this.manager = new BrowserExtensions(join(host.storagePath, "extensions"));
    host.lifetime.finalize(async () => {
      await this.manager.drain();
    });
    host.lifetime.defer(() => {
      for (const entry of this.documents.values())
        entry.document.emit("destroyed");
      this.documents.clear();
    });
  }
  private native(
    context: ToolContext,
    locale: string,
  ): BrowserExtensionNativePort & { fetch: typeof fetch } {
    const execute = (
      command: Parameters<NonNullable<Host["webPages"]>["execute"]>[0],
    ) => {
      if (!this.host.webPages)
        throw new Error("Browser extensions are unavailable");
      return this.host.webPages.execute(command, {
        ...context,
        signal: this.host.signal,
      });
    };
    return {
      loaded: () =>
        execute({ type: "extensions-loaded" }) as Promise<
          NativeBrowserExtension[]
        >,
      load: (directory) =>
        execute({
          type: "extensions-load",
          directory,
        }) as Promise<NativeBrowserExtension>,
      unload: (id) => execute({ type: "extensions-unload", id }).then(() => {}),
      fetch: (input, init) => {
        const transport = this.host.services?.networkTransport;
        if (!transport)
          throw new Error(
            locale.startsWith("zh")
              ? "请启用网络服务后再下载浏览器扩展"
              : "Enable network transport before downloading browser extensions",
          );
        return networkFetch(transport, { signal: this.host.signal })(
          input,
          init,
        );
      },
    };
  }
  async command(
    input: any,
    context: ToolContext,
    locale = "en",
  ): Promise<unknown> {
    const native = this.native(context, locale);
    const signal = AbortSignal.any([this.host.signal, context.signal]);
    if (input.type === "extension-store-reset") {
      const old = this.documents.get(input.documentId);
      old?.document.emit("destroyed");
      this.documents.delete(input.documentId);
      return;
    }
    if (
      input.type === "extension-store-request" ||
      input.type === "extension-store-response"
    ) {
      let current = this.documents.get(input.documentId);
      if (!current) {
        const document = Object.assign(new EventEmitter(), {
          url: input.url,
          destroyed: false,
          mainFrame: {},
          getURL() {
            return this.url;
          },
          isDestroyed() {
            return this.destroyed;
          },
          ipc: { handle() {} },
          send: (_channel: string, name: unknown, value: unknown) => {
            void this.host
              .webPages!.execute(
                {
                  type: "extensions-store-event",
                  instanceId: input.instanceId,
                  documentId: input.documentId,
                  name: String(name),
                  value,
                },
                context,
              )
              .catch(() => {});
          },
        });
        const changed = () => {
          void this.host
            .webPages!.execute(
              {
                type: "extensions-store-prompt",
                instanceId: input.instanceId,
                documentId: input.documentId,
                prompt: current?.store.prompt,
              },
              context,
            )
            .catch(() => {});
        };
        const store = new PageChromeStore(document, {
          assert: () => signal.throwIfAborted(),
          list: () => this.manager.list(native),
          install: async (id, requestSignal, approve) => {
            await this.manager.install(
              native,
              { source: "store", id },
              { signal: requestSignal, approve },
            );
          },
          remove: async (id) => {
            await this.manager.remove(native, id);
          },
          enable: async (id) => {
            await this.manager.setEnabled(native, id, true);
          },
          changed,
        });
        current = { document, store };
        this.documents.set(input.documentId, current);
        signal.addEventListener("abort", () => document.emit("destroyed"), {
          once: true,
        });
      }
      if (input.type === "extension-store-response")
        return current.store.respond(input.token, input.confirmed);
      if (input.gesture)
        current.document.emit(
          "ipc-message",
          { senderFrame: (current.document as any).mainFrame },
          "browser:store-gesture",
        );
      return current.store.call(input.request);
    }
    if (input.type === "extension-pin")
      return this.manager.setPinned(native, input.id, input.pinned);
    if (input.type === "extension-enable")
      return this.manager.setEnabled(native, input.id, input.enabled);
    if (input.type === "extension-remove")
      return this.manager.remove(native, input.id);
    if (input.type === "extension-install") {
      let source = input;
      if (input.source !== "store") {
        const picked =
          input.source === "directory"
            ? await yomni.picker.directory({})
            : await yomni.picker.files({ multiple: false });
        const path =
          typeof picked === "string"
            ? picked
            : Array.isArray(picked)
              ? picked[0]
              : undefined;
        if (!path) return this.manager.list(native);
        source = { source: input.source, path };
      }
      return this.manager.install(native, source, {
        signal,
        approve: async (manifest) =>
          yomni.dialog.confirm({
            title: locale.startsWith("zh")
              ? "安装浏览器扩展"
              : "Install browser extension",
            description: String(manifest.name ?? "Extension"),
          }),
      });
    }
    return this.manager.list(native);
  }
}
