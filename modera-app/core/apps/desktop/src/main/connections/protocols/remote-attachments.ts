import { randomUUID } from "node:crypto";
import { readFile as readLocalFile } from "node:fs/promises";
import { chmod, mkdtemp, rm, writeFile } from "@modera/plugin-sdk/workspace-fs";
import {
  isRemotePath,
  remotePath,
  workspaceUri,
  join,
  basename,
} from "@modera/plugin-sdk/workspace-path";
import type { ModelRequest } from "@modera/contracts";

const directories = new Map<string, Promise<string>>();
/** Transfer only attachments explicitly selected for this run, never a local credential directory. */
export async function stageRemoteAttachment(
  path: string,
  request: ModelRequest,
): Promise<string> {
  if (!isRemotePath(request.workspacePath)) return path;
  if (isRemotePath(path)) {
    if (
      remotePath(path).profileId !== remotePath(request.workspacePath).profileId
    )
      throw new Error("Attachment belongs to another SSH connection");
    return path;
  }
  request.signal.throwIfAborted();
  const bytes = await readLocalFile(path);
  if (bytes.length > 25 * 1024 * 1024)
    throw new Error("Remote attachment exceeds 25 MiB");
  const key = request.runId;
  let directory = directories.get(key);
  if (!directory) {
    directory = mkdtemp(
      workspaceUri(
        remotePath(request.workspacePath).profileId,
        "/tmp/modera-attachments-",
      ),
    ).then(async (path) => {
      await chmod(path, 0o700);
      return path;
    });
    directories.set(key, directory);
  }
  const target = join(
    await directory,
    `${randomUUID()}-${basename(path).replace(/[^a-zA-Z0-9._-]/g, "_")}`,
  );
  request.signal.throwIfAborted();
  await writeFile(target, bytes, { mode: 0o600, flag: "wx" });
  return target;
}
export async function releaseRemoteAttachments(
  request: ModelRequest,
): Promise<void> {
  const directory = directories.get(request.runId);
  directories.delete(request.runId);
  if (directory)
    await directory
      .then((path) => rm(path, { recursive: true, force: true }))
      .catch(() => {});
}
