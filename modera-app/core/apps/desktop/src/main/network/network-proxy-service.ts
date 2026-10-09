/**
 * Owns the user's outbound proxy for the desktop host (D-network).
 *
 * One setting, four surfaces, so a proxied network stays consistent:
 *   1. `process.env` — inherited by anything the host spawns that reads it;
 *   2. CLI children get an explicit copy via `childProxyEnv` (see launch.ts);
 *   3. Chromium sessions — `session.setProxy`, for renderer/plugin web traffic;
 *   4. the main process `fetch` — routed through `net.fetch` so Node's undici
 *      fetch, which ignores `session.setProxy`, does not bypass the proxy.
 *
 * The dialog is renderer-owned; this service is main-owned and never lets the
 * renderer touch `process.env` or the proxy string directly.
 */
import { app, net, session } from "electron";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  applyProxyEnvAssignments,
  chromiumProxyConfig,
  normalizeNetworkProxy,
  proxyEnvAssignments,
  redactProxyUrl,
  restoreProxyEnv,
  snapshotProxyEnv,
  validateNetworkProxy,
  type NetworkProxySettings,
  type NetworkProxySnapshot,
  type NetworkProxyTestResult,
} from "@modera/contracts";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import {
  setCurrentNetworkProxySettings,
  childProxyEnv,
} from "./network-proxy-state";

const SYSTEM_PROXY_TIMEOUT_MS = 3_000;
const PROXY_TEST_URL = "https://github.com/robots.txt";
const PROXY_TEST_TIMEOUT_MS = 8_000;

/** Windows registry proxy, resolved once and cached until settings change. */
async function resolveSystemProxy(): Promise<string> {
  if (process.platform !== "win32") {
    return (
      process.env.HTTPS_PROXY ??
      process.env.https_proxy ??
      process.env.HTTP_PROXY ??
      process.env.http_proxy ??
      ""
    );
  }
  try {
    const { stdout } = await promisify(execFile)(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32/reg.exe"),
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      ],
      { encoding: "utf8", timeout: SYSTEM_PROXY_TIMEOUT_MS, windowsHide: true },
    );
    return parseWindowsProxy(stdout);
  } catch {
    return "";
  }
}

/** `ProxyServer` REG_SZ, preferring the https= endpoint when keyed. */
export function parseWindowsProxy(text: string): string {
  if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(text)) return "";
  const server = text.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)?.[1]?.trim();
  if (!server) return "";
  const selected = server.includes("=")
    ? (server
        .split(";")
        .find((item) => item.startsWith("https="))
        ?.slice(6) ??
      server
        .split(";")
        .find((item) => item.startsWith("http="))
        ?.slice(5))
    : server;
  return selected
    ? selected.includes("://")
      ? selected
      : `http://${selected}`
    : "";
}

export class NetworkProxyService {
  private settings: NetworkProxySettings = { mode: "system" };
  private queue = Promise.resolve();
  private readonly originalEnv = snapshotProxyEnv(process.env);
  private installedFetch = false;
  private sessionHookInstalled = false;

  constructor(private readonly path: string) {}

  async initialize(): Promise<void> {
    try {
      this.settings = normalizeNetworkProxy(await readJson(this.path, null));
    } catch {
      this.settings = { mode: "system" };
    }
    await this.apply(this.settings);
  }

  snapshot(): NetworkProxySnapshot {
    return { settings: this.settings, platform: process.platform };
  }

  /** Persist, then apply. Serialized so two clicks cannot interleave. */
  save(value: unknown): Promise<NetworkProxySettings> {
    const validated = validateNetworkProxy(value);
    if (!validated.ok) throw new Error(validated.error);
    const result = this.queue.then(async () => {
      await writeJson(this.path, validated.value);
      await this.apply(validated.value);
      return validated.value;
    });
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async apply(settings: NetworkProxySettings): Promise<void> {
    this.settings = settings;
    const systemProxy = settings.mode === "system" ? await resolveSystemProxy() : "";
    setCurrentNetworkProxySettings(settings, systemProxy);

    // 1. process.env: restore the snapshot first so switching to `system`
    //    does not leave a previously applied proxy behind.
    if (settings.mode === "system") {
      restoreProxyEnv(this.originalEnv, process.env);
      const effective = childProxyEnv(process.env);
      restoreProxyEnv(snapshotProxyEnv(effective), process.env);
    }
    else applyProxyEnvAssignments(proxyEnvAssignments(settings), process.env);

    // 2. Chromium sessions (renderer + plugin web views).
    const config = await this.chromiumConfig(settings);
    this.installSessionHook();
    await this.applyToSession(session.defaultSession, config);

    // 3. Main-process fetch through the Chromium stack.
    this.installMainFetch();
  }

  private async chromiumConfig(settings: NetworkProxySettings) {
    if (settings.mode !== "system") return chromiumProxyConfig(settings);
    // Resolve the OS proxy into an explicit rule so `net.fetch` honours it.
    const system = await resolveSystemProxy();
    if (!system) return chromiumProxyConfig(settings);
    const resolved = validateNetworkProxy({ mode: "custom", url: system });
    if (!resolved.ok) return chromiumProxyConfig(settings);
    return chromiumProxyConfig(resolved.value);
  }

  private applyToSession(
    target: Electron.Session,
    config: ReturnType<typeof chromiumProxyConfig>,
  ): Promise<void> {
    return target.setProxy(config);
  }

  private installSessionHook(): void {
    if (this.sessionHookInstalled) return;
    this.sessionHookInstalled = true;
    app.on("session-created", (created) => {
      const config = chromiumProxyConfig(
        this.settings.mode === "custom"
          ? this.settings
          : { mode: this.settings.mode },
      );
      void created.setProxy(config).catch(() => {});
    });
  }

  private installMainFetch(): void {
    if (this.installedFetch) return;
    this.installedFetch = true;
    // `net.fetch` routes through the Chromium network stack, so it follows the
    // proxy applied above. Node's global fetch would ignore it.
    globalThis.fetch = net.fetch.bind(net) as typeof fetch;
  }

  async test(value: unknown): Promise<NetworkProxyTestResult> {
    const validated = validateNetworkProxy(value);
    if (!validated.ok) return { ok: false, error: validated.error };
    const partition = `proxy-test-${Date.now().toString(36)}`;
    const probe = session.fromPartition(partition);
    try {
      const config = await this.chromiumConfig(validated.value);
      await probe.setProxy(config);
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        PROXY_TEST_TIMEOUT_MS,
      );
      try {
        const response = await probe.fetch(PROXY_TEST_URL, {
          method: "GET",
          signal: controller.signal,
        });
        if (!response.ok)
          return { ok: false, error: `HTTP ${response.status}` };
        return { ok: true };
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Safe label for logs: proxy URL with credentials redacted. */
  describeForLog(): string {
    if (this.settings.mode !== "custom") return `proxy:${this.settings.mode}`;
    return `proxy:custom:${redactProxyUrl(this.settings.url ?? "")}`;
  }
}
