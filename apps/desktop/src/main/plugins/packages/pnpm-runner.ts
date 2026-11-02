import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

export const PLUGIN_PNPM_VERSION = "11.28.5";
export type PluginPnpmNetwork = Readonly<
  Partial<Record<"HTTP_PROXY" | "HTTPS_PROXY" | "NO_PROXY", string>>
>;
const require = createRequire(
  typeof __filename === "string" ? __filename : import.meta.url,
);

/** Installer-owned process. No plugin code or arbitrary package-manager argv. */
export async function runPluginPnpm(options: {
  directory: string;
  store: string;
  configDirectory: string;
  mode: "resolve" | "install" | "rebuild";
  builds?: readonly string[];
  signal: AbortSignal;
  offline?: boolean;
  network?: PluginPnpmNetwork;
  onOutput?: (text: string) => void;
}): Promise<void> {
  options.signal.throwIfAborted();
  if (options.mode === "rebuild" && !options.builds?.length)
    throw new Error("Explicit dependency build names required");
  const metadataPath = require.resolve("pnpm");
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  if (metadata.version !== PLUGIN_PNPM_VERSION)
    throw new Error("Unexpected plugin pnpm version");
  const metadataCache = join(options.store, "metadata");
  await mkdir(metadataCache, { recursive: true });
  const args = [
    join(dirname(metadataPath), "bin/pnpm.mjs"),
    "install",
    ...(options.mode === "rebuild"
      ? ["--force", "--config.ignore-scripts=false", "--prod", "--no-runtime"]
      : ["--ignore-workspace", "--ignore-scripts", "--prod", "--no-runtime"]),
    options.mode === "rebuild"
      ? "--config.ignore-pnpmfile=true"
      : "--ignore-pnpmfile",
    // --ignore-workspace also skips workspace settings on some pnpm versions.
    // Pin installer policy on argv so it cannot fall back to global defaults.
    "--config.manage-package-manager-versions=false",
    "--config.package-import-method=copy",
    "--config.node-linker=isolated",
    "--config.hoist=false",
    "--config.auto-install-peers=false",
    "--config.strict-peer-dependencies=true",
    "--config.engine-strict=true",
    "--reporter=append-only",
    `--config.store-dir=${options.store}`,
    `--config.cache-dir=${metadataCache}`,
    ...(options.mode === "resolve"
      ? ["--lockfile-only", "--no-frozen-lockfile"]
      : ["--frozen-lockfile"]),
    ...(options.offline ? ["--offline"] : []),
  ];
  const env: Record<string, string> = {};
  // Do not inherit NODE_OPTIONS, package-manager configuration, auth or API keys.
  for (const key of [
    "SystemRoot",
    "WINDIR",
    "PATH",
    "Path",
    "TEMP",
    "TMP",
    "TMPDIR",
    "COMSPEC",
  ])
    if (process.env[key]) env[key] = process.env[key]!;
  // Network routing is an explicit caller option; ambient proxy configuration stays excluded.
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"] as const)
    if (options.network?.[key] !== undefined) env[key] = options.network[key];
  // Lifecycle scripts use "node" even when the installer runs inside Electron.
  // Keep that runtime installer-owned instead of borrowing an external Node ABI.
  const runtimeBin = join(options.configDirectory, "bin");
  await mkdir(runtimeBin, { recursive: true });
  await writeFile(
    join(runtimeBin, process.platform === "win32" ? "node.cmd" : "node"),
    process.platform === "win32"
      ? `@echo off\r\n@"${process.execPath.replaceAll("%", "%%")}" %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`,
    { mode: 0o700 },
  );
  const inheritedPath = env.Path ?? env.PATH ?? "";
  delete env.Path;
  env.PATH = runtimeBin + delimiter + inheritedPath;
  Object.assign(env, {
    HOME: options.configDirectory,
    USERPROFILE: options.configDirectory,
    XDG_CONFIG_HOME: options.configDirectory,
    XDG_CACHE_HOME: options.configDirectory,
    LOCALAPPDATA: options.configDirectory,
    APPDATA: options.configDirectory,
    CI: "true",
    ELECTRON_RUN_AS_NODE: "1",
    npm_config_userconfig: join(options.directory, ".npmrc"),
    npm_config_globalconfig: join(options.configDirectory, "empty.npmrc"),
    PNPM_HOME: options.configDirectory,
    ...(process.versions.electron
      ? {
          npm_config_runtime: "electron",
          npm_config_target: process.versions.electron,
          npm_config_arch: process.arch,
          npm_config_disturl: "https://www.electronjs.org/headers",
        }
      : {}),
  });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: options.directory,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let failure: Error | undefined;
    let tail = "";
    const stop = (reason: Error) => {
      if (failure) return;
      failure = reason;
      if (!child.pid) return;
      if (process.platform === "win32") {
        const killer = spawn(
          join(
            process.env.SystemRoot ?? "C:\\Windows",
            "System32/taskkill.exe",
          ),
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore" },
        );
        killer.on("error", () => child.kill());
        const timer = setTimeout(() => {
          killer.kill();
          child.kill();
        }, 3000);
        timer.unref();
        killer.on("close", () => clearTimeout(timer));
      } else {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    };
    const abort = () =>
      stop(
        new Error("Plugin installation cancelled", {
          cause: options.signal.reason,
        }),
      );
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data: Buffer) => {
        const text = data.toString("utf8");
        tail = (tail + text).slice(-4000);
        try {
          options.onOutput?.(text);
        } catch {
          stop(new Error("Plugin installer output handler failed"));
        }
      });
    const cleanup = () => {
      options.signal.removeEventListener("abort", abort);
    };
    child.once("error", (error) => {
      cleanup();
      reject(error);
    });
    child.once("close", (code) => {
      cleanup();
      if (failure) reject(failure);
      else if (code !== 0)
        reject(new Error(`Plugin pnpm failed (${code}): ${tail}`));
      else resolve();
    });
    options.signal.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted) abort();
  });
  options.signal.throwIfAborted();
}
