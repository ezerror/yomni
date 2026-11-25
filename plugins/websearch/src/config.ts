import { NetworkProxyClient } from "@yomni/plugin-sdk/network-proxy";
import type { PluginContext } from "@yomni/plugin-sdk";
import { selectedEngines } from "./search-engines";
export async function settings(host: PluginContext, projectId?: string) {
  const values = (await host.config?.read())?.values ?? {};
  return {
    engines: selectedEngines(values),
    browserPath: String(values.browserPath ?? ""),
    resolveProxy: (url: string) => {
      const query = host.services?.networkQuery;
      if (!query)
        throw new Error("Connect the application network service and retry.");
      return new NetworkProxyClient({ query })
        .withScope({ ...(projectId ? { projectId } : {}) })
        .resolve(url);
    },
    blocked: String(values.blockedSites ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((host) => {
        if (!/^[a-z0-9.-]+$/i.test(host))
          throw new Error("Invalid blocked host");
        return new RegExp(
          `^https?://([^/]+\\.)?${host.replaceAll(".", "\\.")}(:[0-9]+)?(/|$)`,
          "i",
        );
      }),
    timeoutMs: Number(values.timeoutSeconds ?? 30) * 1000,
  };
}
