import { join } from "node:path";
import {
  chromiumProxyConfig,
  proxyEnvAssignments,
  validateNetworkProxy,
  type NetworkProxySettings,
  type NetworkProxySnapshot,
  type NetworkProxyTestResult,
  type NativeNetworkConfiguration,
  type NativeNetworkStatus,
} from "@yomni/contracts/network-proxy";
import { readJson, writeJson } from "./private-json";
export class NetworkPreferences {
  private settings: NetworkProxySettings = { mode: "system" };
  private queue = Promise.resolve();
  private platform = "";
  private readonly path: string;
  constructor(
    storage: string,
    private readonly native: {
      status(): Promise<NativeNetworkStatus>;
      resolveProxy(url: string): Promise<string>;
      configure(value: NativeNetworkConfiguration): Promise<void>;
      probe(value: {
        proxy: NativeNetworkConfiguration["proxy"];
        url: string;
        timeoutMs: number;
      }): Promise<{ status: number }>;
    },
  ) {
    this.path = join(storage, "preferences.json");
  }
  async initialize() {
    const stored = await readJson<unknown>(this.path, { mode: "system" });
    const value = validateNetworkProxy(stored);
    if (!value.ok)
      throw new Error(
        "Network proxy settings are invalid; save a valid proxy and retry",
      );
    this.settings = value.value;
    await this.apply(this.settings);
  }
  snapshot(): NetworkProxySnapshot {
    return {
      settings: structuredClone(this.settings),
      platform: this.platform,
    };
  }
  async resolve(url: string): Promise<string> {
    await this.queue;
    if (this.settings.mode === "direct") return "";
    const routes = await this.native.resolveProxy(url);
    const route = routes.split(";")[0]?.trim() ?? "";
    if (route === "DIRECT") return "";
    const match = /^(PROXY|HTTPS|SOCKS5?|SOCKS5H)\s+(.+)$/i.exec(route);
    if (!match)
      throw new Error(
        "The application proxy route is unavailable. Check Network settings.",
      );
    // Chromium applies bypass/PAC rules. Restore credentials only for our custom endpoint.
    if (this.settings.mode === "custom") return this.settings.url!;
    const scheme = match[1]!.toUpperCase();
    return `${scheme === "PROXY" ? "http" : scheme === "HTTPS" ? "https" : "socks5"}://${match[2]}`;
  }
  save(input: unknown): Promise<NetworkProxySettings> {
    const value = validateNetworkProxy(input);
    if (!value.ok) return Promise.reject(new Error(value.error));
    const result = this.queue.then(async () => {
      await writeJson(this.path, value.value);
      await this.apply(value.value);
      this.settings = value.value;
      return structuredClone(value.value);
    });
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  private async configuration(
    settings: NetworkProxySettings,
  ): Promise<NativeNetworkConfiguration> {
    const status = await this.native.status();
    this.platform = status.platform;
    const system =
      settings.mode === "system"
        ? validateNetworkProxy({ mode: "custom", url: status.systemProxy })
        : undefined;
    const effective = system?.ok ? system.value : settings;
    return {
      proxy: chromiumProxyConfig(effective),
      environment:
        effective.mode === "system" ? null : proxyEnvAssignments(effective),
    };
  }
  private async apply(settings: NetworkProxySettings) {
    await this.native.configure(await this.configuration(settings));
  }
  async test(input: unknown): Promise<NetworkProxyTestResult> {
    const value = validateNetworkProxy(input);
    if (!value.ok) return { ok: false, error: value.error };
    try {
      const { proxy } = await this.configuration(value.value);
      const response = await this.native.probe({
        proxy,
        url: "https://github.com/robots.txt",
        timeoutMs: 8000,
      });
      return response.status >= 200 && response.status < 300
        ? { ok: true }
        : { ok: false, error: `HTTP ${response.status}` };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  flush() {
    return this.queue;
  }
}
