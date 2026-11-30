import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import {
  mkdtemp,
  rmdir,
  unlink,
  writeFile,
} from "@yomni/plugin-sdk/workspace-fs";
import {
  isRemotePath,
  join,
  remotePath,
} from "@yomni/plugin-sdk/workspace-path";
import type { ModelRequest } from "@yomni/contracts";

interface Staging {
  directory: Promise<string>;
  files: Set<string>;
}
const staging = new WeakMap<ModelRequest, Staging>();

export async function stageRemoteAttachment(
  path: string,
  request: ModelRequest,
): Promise<string> {
  request.signal.throwIfAborted();
  const workspace = request.workspacePath;
  if (isRemotePath(path)) {
    if (
      !isRemotePath(workspace) ||
      remotePath(workspace).profileId !== remotePath(path).profileId
    )
      throw new Error("The attachment belongs to another SSH connection");
    return path;
  }
  if (!isRemotePath(workspace)) return path;
  const content = await readFile(path, { signal: request.signal });
  let current = staging.get(request);
  if (!current) {
    current = {
      directory: mkdtemp(join(workspace, ".yomni-attachments-")),
      files: new Set(),
    };
    staging.set(request, current);
  }
  const extension = extname(path);
  const target = join(
    await current.directory,
    randomUUID() + (/^\.[a-z0-9]{1,10}$/i.test(extension) ? extension : ""),
  );
  current.files.add(target);
  await writeFile(target, content, { flag: "wx", mode: 0o600 });
  return target;
}
export async function releaseRemoteAttachments(
  request: ModelRequest,
): Promise<void> {
  const current = staging.get(request);
  if (!current) return;
  staging.delete(request);
  const directory = await current.directory.catch(() => undefined);
  if (!directory) return;
  await Promise.allSettled(
    [...current.files].map(async (path) => unlink(path)),
  );
  await rmdir(directory).catch(() => undefined);
}
