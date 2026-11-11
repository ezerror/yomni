#!/usr/bin/env node
import { dirname, resolve, join } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function startPluginDev(plugin, host, options) {
  const bridge = await import(
    pathToFileURL(resolve(host, "tools/plugin-dev.mjs"))
  );
  return bridge.startPluginDev(plugin, host, options);
}

export function developmentArguments(
  input,
  cwd = process.cwd(),
  env = process.env,
) {
  const args = [...input];
  const at = args.findIndex(
    (arg) => arg === "--host" || arg.startsWith("--host="),
  );
  let host;
  if (at >= 0) {
    host = args[at].includes("=") ? args[at].slice(7) : args[at + 1];
    args.splice(at, args[at].includes("=") ? 1 : 2);
    if (!host || host.startsWith("--"))
      throw new Error("--host requires a workspace path");
  } else if (env.npm_config_host) {
    host = env.npm_config_host === "true" ? args.shift() : env.npm_config_host;
    if (!host || host.startsWith("--"))
      throw new Error("--host requires a workspace path");
  } else host = env.YOMNI_HOST_WORKSPACE;
  if (!host) {
    let candidate = resolve(cwd);
    while (dirname(candidate) !== candidate) {
      if (
        existsSync(join(candidate, "tools/plugin-dev.mjs")) &&
        existsSync(join(candidate, "apps/desktop/package.json"))
      ) {
        host = candidate;
        break;
      }
      candidate = dirname(candidate);
    }
  }
  if (!host)
    throw new Error("Pass --host <Yomni-workspace> or set YOMNI_HOST_WORKSPACE");
  const dryRun = args.includes("--dry-run");
  return {
    plugin: resolve(cwd),
    host: resolve(cwd, host),
    options: { args: args.filter((arg) => arg !== "--dry-run"), dryRun },
  };
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const { plugin, host, options } = developmentArguments(process.argv.slice(2));
  const result = await startPluginDev(plugin, host, options);
  if (options.dryRun) console.log(JSON.stringify(result, null, 2));
}
