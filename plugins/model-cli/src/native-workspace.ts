import { createHash } from "node:crypto";
import { win32 } from "node:path";
import type { ConversationWorkspaceContext } from "@yomni/plugin-sdk/workspace-bindings";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { nativeHomeKey } from "./cli-ownership";

/** Only native imports and terminal handoffs pin a location. An ordinary
 * Yomni conversation can still switch between registered worktrees. */
export function nativeWorkspaceKey(path: string, source: ConversationWorkspaceContext["source"] = "project") {
  // Do not touch a network share just to disprove a WSL destination.
  const wsl = /^[\\/]{2}wsl(?:\$|\.localhost)[\\/]/i.test(path);
  const address = wsl ? ["wsl", win32.normalize(path).toLowerCase()]
    : isRemotePath(path) ? ["ssh", path] : ["local", nativeHomeKey(path)];
  return createHash("sha256").update(JSON.stringify([source, ...address])).digest("hex");
}

export function workspaceChanged() {
  return Object.assign(new Error("CLI_WORKSPACE_CHANGED"), { code: "CLI_WORKSPACE_CHANGED" });
}

export function matchesNativeWorkspace(key: string, cwd: string | undefined, context?: ConversationWorkspaceContext) {
  if (!cwd || isRemotePath(cwd) || (context && !context.path)) return false;
  return nativeWorkspaceKey(cwd, context?.source) === key &&
    (!context?.path || context.path === cwd || nativeWorkspaceKey(context.path, context.source) === key);
}
