import { isRemotePath, remotePath } from "@modera/plugin-sdk/workspace-path";
import { remoteTransport } from "@modera/plugin-sdk/workspace-transport";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
} from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { childProxyEnv } from "../../network/network-proxy-state";
import { toolchainDirs } from "./toolchain-dirs";

function file(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
/** Codex Desktop installs versioned native binaries outside npm and the usual PATH. */
function codexDesktopBins(executable: string, env: NodeJS.ProcessEnv) {
  if (!/^codex(?:\.exe)?$/i.test(executable)) return [];
  const localAppData = env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  const bin = join(localAppData, "OpenAI", "Codex", "bin");
  try {
    return readdirSync(bin, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(bin, entry.name));
  } catch {
    return [];
  }
}
/** Resolve npm's Windows shims to their Node entrypoint; never concatenate shell commands. */
export function resolveLaunchCandidates(
  executable: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const directories = [
    ...toolchainDirs(env),
    ...codexDesktopBins(executable, env),
  ];
  const extensions =
    process.platform === "win32" && !extname(executable)
      ? [".exe", ".cmd", ""]
      : [""];
  const bases =
    isAbsolute(executable) || /[/\\]/.test(executable)
      ? [resolve(executable)]
      : directories.filter(Boolean).map((dir) => join(dir, executable));
  return [
    ...new Set(
      bases.flatMap((base) => extensions.map((ext) => base + ext)).filter(file),
    ),
  ];
}
/** Resolve npm's Windows shims to their Node entrypoint; never concatenate shell commands. */
export function resolveLaunch(
  executable: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const path = resolveLaunchCandidates(executable, env)[0];
  if (!path) throw new Error(`CLI executable not found: ${executable}`);
  if (/\.(cmd|bat)$/i.test(path)) {
    const source = readFileSync(path, "utf8");
    const entry = source.match(
      /"%(?:dp0|~dp0)%?\\([^"\r\n]+\.(?:js|cjs|mjs))"/i,
    )?.[1];
    if (!entry)
      throw new Error(
        "Unsupported CLI wrapper; select the native executable or Node entrypoint",
      );
    const script = resolve(dirname(path), entry);
    if (!existsSync(script))
      throw new Error("CLI wrapper entrypoint is missing");
    const localNode = join(dirname(path), "node.exe");
    return {
      executable: file(localNode) ? localNode : process.execPath,
      args: [script],
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    };
  }
  if (/\.(cjs|mjs|js)$/i.test(path))
    return {
      executable: process.execPath,
      args: [path],
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    };
  return { executable: path, args: [] as string[], env };
}
export function spawnCli(
  executable: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  if (isRemotePath(options.cwd)) {
    let remoteExecutable = executable;
    if (/^[A-Za-z]:/.test(executable) || executable.includes("\\")) {
      const name = basename(executable)
        .replace(/\.(?:exe|cmd|bat)$/i, "")
        .toLowerCase();
      if (
        [
          "codex",
          "claude",
          "gemini",
          "opencode",
          "qwen",
          "kimi",
          "copilot",
        ].includes(name)
      )
        remoteExecutable = name;
      else
        throw new Error(
          "远程 CLI 需要服务器上的可执行文件名或 POSIX 路径，请配置远程命令名",
        );
    }
    return remoteTransport().spawn(remoteExecutable, args, {
      cwd: options.cwd,
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
  }
  // Every CLI child (codex/claude/acp) inherits the configured outbound proxy
  // here, so a sandboxed child that only speaks HTTP cannot silently bypass it.
  const env = childProxyEnv(options.env ?? process.env);
  const launch = resolveLaunch(executable, env);
  const child = spawn(launch.executable, [...launch.args, ...args], {
    shell: false,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: launch.env,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });
  child.stderr.resume();
  return child;
}
