import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { spawn as spawnWorkspace } from "@yomni/plugin-sdk/workspace-process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
} from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { currentCliProcessScope } from "./process-scope";
import { toolchainDirs, type ToolchainIndex } from "./toolchain-dirs";
import { vendorInstallDirs } from "./vendor-install-dirs";
import { parseWindowsCmdShim } from "./windows-cli-shim";

function file(path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

function nodeEntrypoint(path: string) {
  const extension = extname(path);
  if (/^\.(cjs|mjs|js)$/i.test(extension)) return file(path);
  if (extension) return false;
  try {
    const descriptor = openSync(path, "r");
    try {
      const bytes = Buffer.alloc(128);
      const size = readSync(descriptor, bytes);
      return /^#![^\r\n]*\bnode(?:\s|$)/.test(bytes.toString("utf8", 0, size));
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return false;
  }
}
/** Codex Desktop installs versioned native binaries outside npm and the usual PATH. */
function codexDesktopBins(executable: string, env: NodeJS.ProcessEnv) {
  if (process.platform !== "win32" || !/^codex(?:\.exe)?$/i.test(executable))
    return [];
  const localAppData = env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  const bin = join(localAppData, "OpenAI", "Codex", "bin");
  const locations = [bin, join(localAppData, "Programs", "OpenAI", "Codex", "bin")];
  try {
    locations.push(...readdirSync(bin, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(bin, entry.name)));
  } catch {
    // The installer can expose only an unversioned directory.
  }
  return locations;
}
/** Resolve npm's Windows shims to their Node entrypoint; never concatenate shell commands. */
export function resolveLaunchCandidates(executable: string, env: NodeJS.ProcessEnv = process.env) {
  return [...launchCandidates(executable, env)];
}

// Discovery can stop at the first supported launcher. Full catalog stamps still
// enumerate all candidates, in the same precedence order.
export function* launchCandidates(
  executable: string,
  env: NodeJS.ProcessEnv = process.env,
  index?: ToolchainIndex,
) {
  const extensions =
    process.platform === "win32" && !extname(executable)
      ? [".exe", ".cmd", ""]
      : [""];
  const bases =
    isAbsolute(executable) || /[/\\]/.test(executable)
      ? [resolve(executable)]
      : [...(index?.(executable, extensions) ?? toolchainDirs(env)), ...vendorInstallDirs(executable, env), ...codexDesktopBins(executable, env)]
        .filter(Boolean).map((dir) => join(dir, executable));
  for (const base of new Set(bases)) {
    for (const ext of extensions) {
      const path = base + ext;
      if (file(path)) yield path;
    }
  }
}

/** Bind discovery results to the selected launcher and its current entrypoint.
 * A repaired shim or an in-place CLI upgrade invalidates both lists and misses. */
export function agentModelCatalogInputStamp({
  command, cwd, env = process.env,
}: { command: string; cwd?: string; env?: NodeJS.ProcessEnv }) {
  const input = cwd && /[/\\]/.test(command) ? resolve(cwd, command) : command;
  const candidates = resolveLaunchCandidates(input, env);
  const identity = (path: string) => {
    try {
      const stat = statSync(path, { bigint: true });
      return [path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
    } catch {
      return [path, "unavailable"];
    }
  };
  for (const path of candidates) {
    if (!/\.(cmd|bat)$/i.test(path)) return JSON.stringify(identity(path));
    try {
      const target = resolveCandidate(path, env);
      if (target) return JSON.stringify([path, target.executable, ...target.args].map(identity));
    } catch {
      // Inspecting never executes a wrapper. An unreadable command can be repaired.
    }
  }
  return JSON.stringify(candidates.length ? candidates.map(identity) : [input, "missing"]);
}
type Launch = {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  // Keep interpreter and module resolution through discovery and terminal handoff.
  wrapper?: string;
  nodePath?: string;
};

/** Shared by discovery and actual launches. Keep local paths out of errors. */
export function cliCommandError(command: string, found: boolean) {
  const unsupported = found || (/[/\\]/.test(command) && existsSync(command));
  return unsupported
    ? Object.assign(new Error("Unsupported CLI wrapper or command is not runnable. Select a native executable or Node entrypoint."),
        { code: "CLI_COMMAND_NOT_RUNNABLE" as const })
    : Object.assign(new Error("CLI executable not found. Check the selected program or install the CLI."),
        { code: "CLI_EXECUTABLE_MISSING" as const });
}

export function resolveLaunch(
  executable: string,
  env: NodeJS.ProcessEnv = process.env,
): Launch {
  let found = false;
  for (const path of launchCandidates(executable, env)) {
    found = true;
    const launch = resolveCandidate(path, env);
    if (launch) return launch;
  }
  throw cliCommandError(executable, found);
}

function resolveCandidate(path: string, env: NodeJS.ProcessEnv): Launch | undefined {
  if (/\.(cmd|bat)$/i.test(path)) {
    const shim = parseWindowsCmdShim(readFileSync(path, "utf8"));
    if (!shim) return;
    const target = resolve(dirname(path), shim.kind === "direct" ? shim.target : shim.script);
    if (shim.kind === "direct") {
      return file(target) ? { executable: target, args: [], env } : undefined;
    }
    if (!nodeEntrypoint(target)) return;
    const localNode = join(dirname(path), "node.exe");
    const sibling = file(localNode);
    const nodePath = shim.nodePathPrefix && [shim.nodePathPrefix, env.NODE_PATH].filter(Boolean).join(";");
    return {
      executable: sibling ? localNode : process.execPath,
      args: [target],
      env: { ...env, ELECTRON_RUN_AS_NODE: "1", ...(nodePath && { NODE_PATH: nodePath }) },
      ...(nodePath && { nodePath }),
      ...(sibling || nodePath ? { wrapper: path } : {}),
    };
  }
  if (nodeEntrypoint(path))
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
  options: { cwd?: string; env?: NodeJS.ProcessEnv; replaceEnv?: boolean } = {},
) {
  const scope = currentCliProcessScope();
  scope?.signal.throwIfAborted();
  if (isRemotePath(options.cwd)) {
    const child = spawnWorkspace("sh", remoteCliArgs(executable, args), {
      cwd: options.cwd,
      stdio: "pipe",
    }) as ChildProcessWithoutNullStreams;
    scope?.track(child);
    // As with local processes, keep diagnostic traffic out of the protocol
    // and drain it so a full stderr pipe cannot block stdout replies.
    child.stderr?.resume();
    return child;
  }
  // Every CLI child (codex/claude/acp) inherits the configured outbound proxy
  // here, so a sandboxed child that only speaks HTTP cannot silently bypass it.
  const env = options.replaceEnv
    ? { ...options.env }
    : { ...process.env, ...options.env };
  const launch = resolveLaunch(executable, env);
  const child = spawn(launch.executable, [...launch.args, ...args], {
    shell: false,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: launch.env,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });
  scope?.track(child);
  child.stderr.resume();
  return child;
}

export function remoteCliArgs(executable: string, args: readonly string[]) {
  return [
    "-c",
    'export PATH="$HOME/.local/bin:$PATH"; exec "$@"',
    "yomni-cli",
    executable,
    ...args,
  ];
}
