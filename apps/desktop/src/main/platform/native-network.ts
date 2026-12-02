import { app, net, session, type Session } from "electron";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  applyProxyEnvAssignments,
  snapshotProxyEnv,
  restoreProxyEnv,
  type NativeNetworkConfiguration,
} from "@yomni/contracts/network-proxy";
import type { NativeNetworkPorts } from "./network-source";
import { fetchManualRedirect } from "./native-manual-fetch";
/** Native process/session adapter. It neither loads nor interprets user preferences. */
export class NativeNetworkAdapter implements NativeNetworkPorts {
  private originalEnvironment = snapshotProxyEnv(process.env);
  private originalFetch = globalThis.fetch;
  private sessions = new Set<Session>();
  private configuration: NativeNetworkConfiguration = {
    proxy: { mode: "system" },
    environment: null,
  };
  private queue = Promise.resolve();
  private current: { token: symbol; detach: () => void } | undefined;
  private started = false;
  readonly fetch: typeof fetch = async (input, init) => {
    const original = input instanceof Request ? input : undefined;
    const method = (init?.method ?? original?.method ?? "GET").toUpperCase();
    if (
      (init?.redirect ?? original?.redirect) === "manual" &&
      (method === "GET" || method === "HEAD")
    ) {
      const request = new Request(input, init);
      if (/^https?:/.test(request.url))
        return fetchManualRedirect(request, request.credentials);
    }
    return net.fetch(input instanceof URL ? input.href : input, init);
  };
  private sessionCreated = (target: Session) => {
    this.sessions.add(target);
    void target
      .setProxy(this.configuration.proxy)
      .catch((error) => console.warn("Native proxy application failed", error));
  };
  start() {
    if (this.started) return;
    this.started = true;
    this.originalEnvironment = snapshotProxyEnv(process.env);
    this.originalFetch = globalThis.fetch;
    this.sessions.add(session.defaultSession);
    app.on("session-created", this.sessionCreated);
    globalThis.fetch = this.fetch;
  }
  async status() {
    return {
      platform: process.platform,
      systemProxy: await resolveSystemProxy(this.originalEnvironment),
    };
  }
  async resolveProxy(url: string) {
    await this.queue;
    return session.defaultSession.resolveProxy(url);
  }
  configure(
    value: NativeNetworkConfiguration,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    const token = Symbol("native proxy owner");
    const revoke = () => {
      if (this.current?.token !== token) return;
      this.current.detach();
      this.current = undefined;
      void this.enqueue(() =>
        this.apply({ proxy: { mode: "system" }, environment: null }),
      ).catch((error) => console.warn("Native proxy reset failed", error));
    };
    this.current?.detach();
    signal.addEventListener("abort", revoke, { once: true });
    this.current = {
      token,
      detach: () => signal.removeEventListener("abort", revoke),
    };
    return this.enqueue(async () => {
      signal.throwIfAborted();
      await this.apply(value);
      if (signal.aborted) revoke();
    });
  }
  private enqueue(operation: () => Promise<void>) {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }
  private async apply(value: NativeNetworkConfiguration) {
    this.configuration = structuredClone(value);
    restoreProxyEnv(this.originalEnvironment, process.env);
    if (value.environment)
      applyProxyEnvAssignments(value.environment, process.env);
    await Promise.all(
      [...this.sessions].map((target) => target.setProxy(value.proxy)),
    );
  }
  async probe(
    value: Parameters<NativeNetworkPorts["probe"]>[0],
    signal: AbortSignal,
  ) {
    const target = session.fromPartition(`network-probe-${randomUUID()}`);
    const combined = AbortSignal.any([
      signal,
      AbortSignal.timeout(value.timeoutMs),
    ]);
    try {
      await target.setProxy(value.proxy);
      combined.throwIfAborted();
      const response = await target.fetch(value.url, {
        signal: combined,
        credentials: "omit",
      });
      try {
        return { status: response.status };
      } finally {
        await response.body?.cancel();
      }
    } finally {
      await target.closeAllConnections();
    }
  }
  async close() {
    this.current?.detach();
    this.current = undefined;
    app.removeListener("session-created", this.sessionCreated);
    await this.enqueue(() =>
      this.apply({ proxy: { mode: "system" }, environment: null }),
    );
    if (globalThis.fetch === this.fetch) globalThis.fetch = this.originalFetch;
    this.sessions.clear();
    this.started = false;
  }
}
/** Native OS fact, independent of network preference policy. */
async function resolveSystemProxy(
  environment: Record<string, string | undefined>,
): Promise<string> {
  if (process.platform !== "win32")
    return (
      environment.HTTPS_PROXY ??
      environment.https_proxy ??
      environment.HTTP_PROXY ??
      environment.http_proxy ??
      ""
    );
  try {
    const { stdout } = await promisify(execFile)(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32/reg.exe"),
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      ],
      { encoding: "utf8", timeout: 3000, windowsHide: true },
    );
    return parseWindowsProxy(stdout);
  } catch {
    return "";
  }
}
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
