import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import { bookmarkView } from "./data/bookmark-view";
import { faviconUrl } from "./data/favicon";
import { normalizeBrowserUrl } from "@yomni/contracts";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import manifest from "../yomni-manifest.json";
import { BrowserTakeovers, type BrowserToolInput } from "./takeover";
import { browserTools } from "./tools";
import { BrowserDataActions } from "./data/actions";
import { BrowserExtensionActions } from "./extensions/actions";
import { startPageUrl } from "./start-page";
import { browserAnnotations } from "./annotations";

type DomainPluginContext = PluginContext & DesktopPluginCapabilities;
const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    const data = new BrowserDataActions(host);
    const extensions = new BrowserExtensionActions(host);
    const tools = browserTools(host);
    const takeovers = new BrowserTakeovers(host);
    const registered = await definePlugin<DomainPluginContext>((yomni) => {
      for (const provider of manifest.declarations.provides.providers)
        yomni.providers.register(provider);
      for (const declaration of manifest.declarations.provides.commands)
        yomni.command.register({
          ...declaration,
          visibility: declaration.visibility as "public" | "private",
          async run(raw, execution) {
            const input = raw as Record<string, any>;
            const context = execution.context;
            context.signal.throwIfAborted();
            const name = declaration.id.slice("yomni.browser.".length);
            if (name.startsWith("tool.")) {
              const tool = tools.find(
                (tool) =>
                  tool.definition.id ===
                  "browser_" + name.slice(5).replaceAll("-", "_"),
              );
              if (!tool) throw new Error("Unknown browser operation");
              return tool.execute(raw, context);
            }
            if (name === "open" || name === "new-tab") {
              if (!host.panels) throw new Error("Panel navigation unavailable");
              const url = name === "open" ? normalizeBrowserUrl(input.url) : "";
              // A single-page link hands navigation to the destination panel.
              // The source command is cancelled when that panel takes focus.
              if (host.webPages && input.separatePanel !== true) {
                await host.webPages.execute(
                  {
                    type: "create",
                    panel: "yomni.browser.preview",
                    resource: JSON.stringify({
                      key: crypto.randomUUID(),
                      url,
                      automated: true,
                    }),
                    ...(url ? { url } : {}),
                  },
                  context,
                );
                return { opened: true };
              }
              await host.panels.open(
                "yomni.browser.preview",
                JSON.stringify({ key: crypto.randomUUID(), url }),
                context,
              );
              return { opened: true };
            }
            if (name === "visit") {
              await data.store.recordVisit(
                normalizeBrowserUrl(input.url),
                input.title || input.url,
                faviconUrl(input.favicon),
              );
              return;
            }
            if (name === "bookmark") {
              const favicon = faviconUrl(input.favicon);
              if (input.operation === "remove") {
                if (!input.id) throw new Error("Bookmark required");
                await data.store.remove("bookmarks", input.id);
              } else if (input.operation === "save") {
                await data.store.saveBookmark({
                  ...(input.id ? { id: input.id } : {}),
                  title: input.title || input.url,
                  url: normalizeBrowserUrl(input.url),
                  folder: input.folder || "",
                  ...(favicon ? { favicon } : {}),
                });
              } else
                await data.store.addBookmarks([
                  {
                    title: input.title || input.url,
                    url: normalizeBrowserUrl(input.url),
                    ...(favicon ? { favicon } : {}),
                  },
                ]);
              host.invalidateUi?.();
              return bookmarkView(data.store);
            }
            if (name === "extensions")
              return extensions.command(
                input,
                context,
                execution.request?.locale ?? "en",
              );
            const result = await data.act(
              { id: input.operation, value: JSON.stringify(input.value) },
              context.signal,
            );
            context.signal.throwIfAborted();
            if (
              ![
                "dataSummary",
                "scanBrowsers",
                "history",
                "revealPassword",
              ].includes(input.operation)
            )
              host.invalidateUi?.();
            return result;
          },
        });
      yomni.ui.renderer({
        id: "yomni.browser.takeover",
        scope: "conversation",
        hostRenderer: "takeover",
        actions: ["complete", "skip"],
        requiredPermissions: ["yomni.browser.control"],
        async render(request, context) {
          const data = takeovers.view(context);
          return {
            title: request.locale.startsWith("zh")
              ? "需要你操作"
              : "Your action is needed",
            hidden: !data,
            data,
            children: [],
          };
        },
        async act(action, context) {
          takeovers.respond(context, action.value, action.id);
        },
      });
      yomni.ui.renderer({
        id: "yomni.browser.preview",
        persistentSession: true,
        launcher: {
          multiple: true,
          title: "Browser",
          description: "Browse web pages",
          icon: "globe",
          locales: { "zh-CN": { title: "浏览器", description: "浏览网页" } },
        },
        hostRenderer: "browser",
        restoreVersion: 1,
        nativeCapabilities: ["web-preview"],
        nativeHandlers: { browserExtensions: "yomni.browser.extensions" },
        requiredPermissions: [
          "yomni.network.fetch",
          "yomni.browser.control",
          "yomni.fs.read",
          "yomni.storage.read",
          "yomni.storage.write",
          "yomni.process.spawn",
        ],
        commandLimits: { maxInputChars: 4000 },
        commands: [
          "yomni.browser.open",
          "yomni.browser.new-tab",
          "yomni.browser.visit",
          "yomni.browser.bookmark",
          "yomni.browser.data",
          "yomni.browser.extensions",
        ],
        async render(request, context) {
          let url = "";
          const payload = request.resource?.startsWith("{")
            ? (JSON.parse(request.resource) as {
                url?: string;
                automated?: boolean;
              })
            : undefined;
          const managed = payload?.automated === true;
          const initial = payload ? payload.url : request.resource;
          const resource =
            initial ||
            (managed
              ? ""
              : startPageUrl(
                  (await host.config?.read())?.values.startPage ?? "",
                ));
          if (resource) {
            const parsed = new URL(resource);
            if (
              !["http:", "https:"].includes(parsed.protocol) ||
              parsed.username ||
              parsed.password
            )
              throw new Error("Invalid preview URL");
            url = parsed.href;
          }
          const bookmarks = await bookmarkView(data.store);
          return {
            title: url
              ? new URL(url).hostname
              : request.locale.startsWith("zh")
                ? "浏览器"
                : "Browser",
            data: {
              url,
              managed,
              ...bookmarks,
            },
            children: [],
          };
        },
      });
    }).activate(host);
    return {
      ...registered,
      services: {
        ...registered?.services,
        "yomni.browser.annotations": browserAnnotations(host),
      },
      settings: { timeoutMs: 120000, commands: ["yomni.browser.data"] },
      tools: tools.map((tool) => ({
        ...tool,
        async prepare(input) {
          return { input, preview: undefined, executionTimeoutMs: 1_800_000 };
        },
        execute(input, context) {
          if (!host.command) throw new Error("Host commands unavailable");
          const command = host.command(context);
          const request = input as BrowserToolInput;
          const { takeover: _takeover, ...args } = request;
          return takeovers.run(
            tool.definition.id,
            request,
            context,
            (instanceId) =>
              command.execute(
                "yomni.browser.tool." +
                  tool.definition.id.slice(8).replaceAll("_", "-"),
                instanceId ? { ...args, instanceId } : args,
              ),
          );
        },
      })),
    };
  };

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
