import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import {
  definePlugin,
  type PluginManifest,
  type PluginModule,
} from "@yomni/plugin-sdk";
import { type ToolContribution } from "@yomni/plugin-sdk/agent";
import { SearchDiagnostics } from "./diagnostics";
import { scanBrowsers } from "@yomni/plugin-sdk/browser";
import { BrowserDriver } from "@yomni/plugin-sdk/browser";
import { config, settings } from "./config";
import { fetchDefinition, fetchPage } from "./fetch";
import { searchDefinition } from "./search";
import { searchWeb } from "./engines";
import manifest from "../yomni-manifest.json";
let drivers: BrowserDriver[] = [];
const activateContributions: PluginModule["activate"] = async (host) => {
  const diagnostics = new SearchDiagnostics(host.storagePath);
  // Each driver serializes its own isolated contexts; separate lanes allow independent reads.
  const browsers = Array.from({ length: 4 }, () => new BrowserDriver());
  drivers = browsers;
  let nextBrowser = 0;
  const selectBrowser = () => browsers[nextBrowser++ % browsers.length]!;
  const tools: ToolContribution[] = [
    {
      definition: searchDefinition,
      async execute(raw, context) {
        const input = raw as { query: string; maxResults?: number };
        if (!input.query.trim()) throw new Error("EMPTY_QUERY");
        const trace = diagnostics.operation("search");
        const options = await settings(host, context.projectId);
        trace("start", {
          engine: options.engine,
          proxySource: "application",
          timeoutMs: options.timeoutMs,
          scope: context.projectId ?? "global",
        });
        const signal = AbortSignal.any([
          context.signal,
          host.signal,
          AbortSignal.timeout(options.timeoutMs),
        ]);
        return selectBrowser()
          .withPage(
            options.browserPath,
            signal,
            (page) =>
              searchWeb(
                page,
                options.engine,
                input.query.trim(),
                input.maxResults ?? 5,
                signal,
                trace,
              ),
            {
              dynamic: true,
              resolveProxy: options.resolveProxy,
              blocked: options.blocked,
              trace,
            },
          )
          .then((result) => {
            trace("complete", {
              status: result.status,
              count: result.results.length,
            });
            const results = result.results.filter(
              (item) => !options.blocked.some((rule) => rule.test(item.url)),
            );
            return {
              ...result,
              results,
              status:
                result.status === "ok" && !results.length
                  ? ("no_results" as const)
                  : result.status,
            };
          })
          .catch((cause: unknown) => {
            trace("failed", {
              error: String(cause),
              cancelled: context.signal.aborted,
              timeout: signal.aborted && !context.signal.aborted,
            });
            context.signal.throwIfAborted();
            host.signal.throwIfAborted();
            const detail = signal.aborted
              ? `Timed out after ${options.timeoutMs / 1000}s / 搜索超时`
              : cause instanceof Error
                ? cause.message
                : String(cause);
            throw new Error(
              `WEB_SEARCH_FAILED [${options.engine}]: ${detail}. Check the network or change Search engine in plugin settings / 请检查网络，或在插件配置中切换搜索引擎。`,
            );
          });
      },
    },
    {
      definition: fetchDefinition,
      async execute(raw, context) {
        const trace = diagnostics.operation("fetch");
        const options = await settings(host, context.projectId);
        trace("start", {
          proxySource: "application",
          timeoutMs: options.timeoutMs,
        });
        const signal = AbortSignal.any([
          context.signal,
          host.signal,
          AbortSignal.timeout(options.timeoutMs),
        ]);
        return selectBrowser()
          .withPage(
            options.browserPath,
            signal,
            (page) =>
              fetchPage(
                page,
                raw as { url: string; offset?: number; maxChars?: number },
                signal,
              ),
            {
              dynamic: true,
              resolveProxy: options.resolveProxy,
              blocked: options.blocked,
              trace,
            },
          )
          .then((result) => {
            trace("complete", { characters: result.text.length });
            return result;
          })
          .catch((error) => {
            trace("failed", {
              error: String(error),
              cancelled: context.signal.aborted,
            });
            throw error;
          });
      },
    },
  ];
  const registered = await definePlugin((yomni) => {
    for (const contribution of manifest.declarations.consumes.slots)
      yomni.slots.contribute(contribution);
    for (const declaration of manifest.declarations.provides.commands)
      yomni.command.register({
        ...declaration,
        visibility: declaration.visibility as "public" | "private",
        async run(input, execution) {
          execution.context.signal.throwIfAborted();
          if (declaration.id === "yomni.websearch.search")
            return tools[0]!.execute(input, execution.context);
          if (declaration.id === "yomni.websearch.fetch")
            return tools[1]!.execute(input, execution.context);
          if (declaration.id === "yomni.websearch.diagnostics")
            return diagnostics.read();
          return scanBrowsers();
        },
      });
  }).activate(host);
  return {
    ...registered,
    settings: {
      commands: ["yomni.websearch.browsers", "yomni.websearch.diagnostics"],
    },
    tools: tools.map((tool, index) => ({
      ...tool,
      execute(input, context) {
        if (!host.command)
          throw new Error("Host command dispatcher unavailable");
        return host
          .command(context)
          .execute(
            index === 0 ? "yomni.websearch.search" : "yomni.websearch.fetch",
            input,
          );
      },
    })),
  };
};
export const deactivate: PluginModule["deactivate"] = async () => {
  const current = drivers;
  drivers = [];
  await Promise.all(current.map((browser) => browser.close()));
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
