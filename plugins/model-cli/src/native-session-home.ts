import { homedir } from "node:os";
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import type { HistoryRecord } from "./session-history";

export function systemCodexHome(env: NodeJS.ProcessEnv = process.env) {
  const value = env.CODEX_HOME;
  return value && isAbsolute(value) ? value : join(homedir(), ".codex");
}

export function claudeHome() {
  const value = process.env.CLAUDE_CONFIG_DIR;
  return value && isAbsolute(value) ? value : join(homedir(), ".claude");
}

function accountDirectory(key: string, fallback: string) {
  const path = process.env[key];
  return path && isAbsolute(path) ? path : join(homedir(), fallback);
}
export const kimiHome = () => accountDirectory("KIMI_CODE_HOME", ".kimi-code");
export const kiroHome = () => accountDirectory("KIRO_HOME", ".kiro");
export const grokHome = () => accountDirectory("GROK_HOME", ".grok");
export const xdgDataHome = () => accountDirectory("XDG_DATA_HOME", ".local/share");

/** Only adapters that bind their native configuration on the next run.
 * Droid's history root is the .factory directory inside its launch home. */
export function historyNativeHome(record: HistoryRecord) {
  switch (record.entry.agent) {
    case "codex":
    case "claude":
    case "kimi":
    case "copilot":
      return record.root;
    case "kiro":
      return dirname(dirname(record.root));
    case "opencode":
      return dirname(dirname(record.path));
    case "grok":
    case "droid":
      return dirname(record.root);
    case "hermes":
      return dirname(record.path);
    case "cline":
      return basename(record.root) === "sessions" && basename(dirname(record.root)) === "data"
        ? dirname(dirname(record.root)) : undefined;
  }
}

export function matchesNativeHome(saved: string | undefined, current: string | undefined) {
  // Old checkpoints do not have a root. The first confirmed use pins it.
  return saved === undefined || (!!current && isAbsolute(saved) && isAbsolute(current) && !relative(saved, current));
}

export function checkNativeHome(saved: string | undefined, current: string | undefined) {
  if (!matchesNativeHome(saved, current))
    throw new Error("Reconnect the original CLI configuration before continuing this chat.");
}

export function clineHome(env = process.env, home = homedir()) {
  const path = env.CLINE_DIR?.trim();
  return path && isAbsolute(path) ? path : join(home, ".cline");
}

function directory(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

export function hermesHome(env = process.env, home = homedir()) {
  const configured = env.HERMES_HOME?.trim();
  const local = env.LOCALAPPDATA?.trim();
  let root = join(home, ".hermes");
  if (configured && isAbsolute(configured)) root = configured;
  else if (
    process.platform === "win32" &&
    local &&
    isAbsolute(local) &&
    local.length <= 32768
  ) {
    const modern = join(local, "hermes");
    if (directory(modern) || !directory(root)) root = modern;
  }
  if (basename(dirname(root)) === "profiles") return root;
  let name;
  try {
    name = readFileSync(join(root, "active_profile"), "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return root;
    throw new Error("Check the active CLI profile before continuing.");
  }
  if (!/^[\w.-]+$/.test(name) || ["default", ".", ".."].includes(name))
    return root;
  const path = join(root, "profiles", name);
  return directory(path) ? path : root;
}
