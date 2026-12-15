import { realpath, stat } from "node:fs/promises";
import { isAbsolute, isRemotePath, physicalPath, relative, resolve } from "@yomni/plugin-sdk/workspace-path";
import { AcpAgentError } from "../transport/acp/acp-errors";
import type { AgentRpc } from "../transport/stdio-rpc";

export type AcpFolderRefusal = (error: unknown, sessionId: string, cwd: string) => boolean;

// OpenCode also uses invalid-params for unrelated startup errors. Its folder
// refusal identifies both the requested session and the rejected directory.
export const openCodeFolderRefusal: AcpFolderRefusal = (error, sessionId, cwd) => {
  if (!(error instanceof AcpAgentError) || error.code !== -32602) return false;
  const data = error.data as Record<string, unknown> | null;
  return !!data && typeof data === "object" && !Array.isArray(data) &&
    Object.keys(data).length === 2 && data.sessionId === sessionId && data.cwd === cwd;
};

interface Page {
  sessions: Array<{ sessionId: string; cwd: string }>;
  nextCursor?: string | null;
}

function insideProject(root: string, target: string) {
  const path = relative(root, target);
  return path !== ".." && !path.startsWith("../") && !path.startsWith("..\\") && !isAbsolute(path);
}

export async function listedAcpFolder(
  rpc: AgentRpc, sessionId: string, workspace: string, signal: AbortSignal,
): Promise<string | undefined> {
  const cursors = new Set<string>();
  const deadline = Date.now() + 30_000;
  let cursor: string | undefined;
  // Omitting cwd is intentional: a scoped list would never find a moved chat.
  for (;;) {
    signal.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Session lookup timed out. Reopen the original project and retry.");
    const page: Page = await rpc.request<Page>("session/list", cursor ? { cursor } : {}, remaining);
    signal.throwIfAborted();
    if (!Array.isArray(page?.sessions) || page.sessions.some(row =>
      !row || typeof row.sessionId !== "string" || typeof row.cwd !== "string")) return;
    const matches = page.sessions.filter(row => row.sessionId === sessionId);
    if (matches.length > 1) return;
    if (matches.length) {
      const folder = matches[0]!.cwd;
      if (folder === physicalPath(workspace) || isRemotePath(folder) || !isAbsolute(folder)) return;
      if (isRemotePath(workspace) && !folder.startsWith("/")) return;
      // Keep the same project and SSH authority as the ACP file and terminal
      // clients. Check the physical target as well as the folder in the list.
      const target = resolve(workspace, folder);
      if (!insideProject(workspace, target)) return;
      const [root, actual] = await Promise.all([realpath(workspace), realpath(target)]);
      if (!insideProject(root, actual) || !(await stat(actual)).isDirectory())
        throw new Error("Open the original project folder to continue this CLI session.");
      signal.throwIfAborted();
      return folder;
    }
    const next: string | null | undefined = page.nextCursor;
    if (next == null) return;
    if (typeof next !== "string" || !next.trim() || cursors.has(next)) return;
    cursors.add(next);
    cursor = next;
  }
}
