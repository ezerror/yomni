import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { HistoryRecord } from "./session-history";

export function systemCodexHome(env: NodeJS.ProcessEnv = process.env) {
  const value = env.CODEX_HOME;
  return value && isAbsolute(value) ? value : join(homedir(), ".codex");
}

export function claudeHome() {
  const value = process.env.CLAUDE_CONFIG_DIR;
  return value && isAbsolute(value) ? value : join(homedir(), ".claude");
}

/** Only adapters that bind their native configuration on the next run.
 * Droid's history root is the .factory directory inside its launch home. */
export function historyNativeHome(record: HistoryRecord) {
  switch (record.entry.agent) {
    case "codex":
    case "claude":
    case "copilot":
      return record.root;
    case "droid":
      return dirname(record.root);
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
