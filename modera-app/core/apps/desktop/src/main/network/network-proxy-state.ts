/**
 * Ambient network-proxy settings for child processes.
 *
 * Kept Electron-free on purpose: `connections/transport/launch.ts` imports this
 * module and is exercised by plain-Node vitest runs. The Electron-dependent
 * side (applying to Chromium sessions, `net.fetch`, and `process.env`) lives in
 * `network-proxy-service.ts`, which writes here before any child is spawned.
 */
import {
  applyProxyEnvAssignments,
  normalizeNetworkProxy,
  proxyEnvAssignments,
  stripProxyEnv,
  type NetworkProxySettings,
} from "@modera/contracts";

let current: NetworkProxySettings = { mode: "system" };

export function currentNetworkProxySettings(): NetworkProxySettings {
  return current;
}

/** Called by the main-process service after a settings change is persisted. */
export function setCurrentNetworkProxySettings(value: unknown): void {
  current = normalizeNetworkProxy(value);
}

/**
 * A child environment with the current proxy applied on top of `base`.
 *
 * `system` mode leaves `base` untouched (the child inherits whatever the host
 * had). `direct`/`custom` first strip every proxy key so a previous value
 * cannot leak, then apply the mode's assignments. `custom` sets the proxy.
 */
export function childProxyEnv(
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const settings = current;
  if (settings.mode === "system") return { ...base };
  const env: NodeJS.ProcessEnv = stripProxyEnv(base);
  applyProxyEnvAssignments(proxyEnvAssignments(settings), env);
  return env;
}
