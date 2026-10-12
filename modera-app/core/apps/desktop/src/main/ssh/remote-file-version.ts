import { createHash, randomUUID } from "node:crypto";
import { dirname, join, relative } from "@modera/plugin-sdk/workspace-path";
import { SshOperationError } from "./ssh-operation";

// Port of snow-app's readSshFileWithVersion/writeSshFileWithOptions protocol.
// SFTP has no compare-and-swap primitive: hash checks reduce conflicts but do
// not promise an atomic transaction against concurrent writers.
export interface RemoteFileVersion {
  exists: boolean;
  size?: number;
  mtimeMs?: number;
  mode?: number;
  sha256?: string;
}
interface FileAccess {
  file(operation: string, args: any[]): Promise<any>;
}
const sha256 = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");
const metadata = (info: any) => ({
  size: info.size,
  mtimeMs: info.mtimeMs,
  mode: info.mode,
});
export const sameVersion = (a: RemoteFileVersion, b: RemoteFileVersion) =>
  a.exists === b.exists &&
  (!a.exists ||
    (a.size === b.size &&
      a.mtimeMs === b.mtimeMs &&
      a.mode === b.mode &&
      a.sha256 === b.sha256));
export async function readVersion(
  files: FileAccess,
  path: string,
  maxBytes = 32 * 1024 * 1024,
) {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0 ||
    maxBytes > 32 * 1024 * 1024
  )
    throw new RangeError("Invalid remote file size limit");
  let before;
  try {
    before = await files.file("lstat", [path]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { content: null, version: { exists: false } as RemoteFileVersion };
    throw error;
  }
  if (!before.isFile())
    throw new Error("Remote versioned edits require a regular file");
  if (before.size > maxBytes)
    throw new Error("Remote file exceeds read size limit");
  const content = (await files.file("readFile", [path])) as Buffer;
  const after = await files.file("lstat", [path]);
  if (content.length > maxBytes)
    throw new Error("Remote file exceeds read size limit");
  if (
    !after.isFile() ||
    content.length !== after.size ||
    JSON.stringify(metadata(before)) !== JSON.stringify(metadata(after))
  )
    throw new SshOperationError(
      "SSH_FILE_CHANGED_DURING_READ",
      "文件在读取过程中发生变化，请重新加载",
    );
  return {
    content,
    version: {
      exists: true,
      ...metadata(after),
      sha256: sha256(content),
    } as RemoteFileVersion,
  };
}

export async function writeVersion(
  files: FileAccess,
  path: string,
  input: {
    content: Buffer | string;
    expectedVersion: RemoteFileVersion;
    signal?: AbortSignal;
    mode?: number;
    workspaceRoot?: string;
  },
) {
  const data = Buffer.isBuffer(input.content)
    ? input.content
    : Buffer.from(input.content);
  if (data.length > 32 * 1024 * 1024)
    throw new Error("Remote file exceeds 32 MiB limit");
  if (!input.expectedVersion)
    throw new Error("Expected remote file version required");
  const check = async () => {
    input.signal?.throwIfAborted();
    if (input.workspaceRoot) {
      const parent = (await files.file("realpath", [dirname(path)])) as string;
      const root = (await files.file("realpath", [
        input.workspaceRoot,
      ])) as string;
      const rel = relative(root, parent);
      if (rel === ".." || rel.startsWith("../") || rel.startsWith("/"))
        throw new SshOperationError(
          "SSH_WORKSPACE_BOUNDARY",
          "保存路径已移出工作区",
        );
    }
    if (
      !sameVersion(
        input.expectedVersion,
        (await readVersion(files, path)).version,
      )
    )
      throw new SshOperationError(
        "SSH_FILE_CONFLICT",
        "文件已被其他程序修改，请重新打开后再保存",
      );
  };
  const temporary = join(dirname(path), `.modera-${randomUUID()}.tmp`);
  let staged = false,
    publishing = false,
    fsynced = false;
  let handle: any;
  try {
    await check();
    handle = await files.file("open", [temporary, "wx", 0o600]);
    staged = true;
    for (let offset = 0; offset < data.length; offset += 64 * 1024) {
      input.signal?.throwIfAborted();
      await handle.write(data.subarray(offset, offset + 64 * 1024));
    }
    await handle.chmod(
      (input.expectedVersion.mode ?? input.mode ?? 0o600) & 0o777,
    );
    try {
      await handle.sync();
      fsynced = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOTSUP") throw error;
    }
    await handle.close();
    handle = undefined;
    await check();
    publishing = true;
    if (input.expectedVersion.exists) {
      // Never fall back to truncation or delete+rename for an existing file.
      await files.file("rename", [temporary, path]);
      staged = false;
    } else {
      // Exclusive creation cannot clobber a file created after the final check.
      await files.file("writeFile", [
        path,
        data,
        { flag: "wx", mode: input.mode ?? 0o600 },
      ]);
      fsynced = false;
    }
    const saved = await readVersion(files, path);
    if (saved.version.sha256 !== sha256(data))
      throw new SshOperationError(
        "SSH_FILE_VERIFY_FAILED",
        "保存后内容复核失败，文件可能已经写入",
        "possible",
      );
    return {
      version: saved.version,
      bytes: data.length,
      guarantee: input.expectedVersion.exists
        ? "atomic_best_effort"
        : "exclusive_create",
      durability: { fsynced, posixRename: input.expectedVersion.exists },
    };
  } catch (error) {
    if (publishing)
      throw new SshOperationError(
        error instanceof SshOperationError
          ? error.code
          : "SSH_FILE_WRITE_FAILED",
        `${error instanceof Error ? error.message : String(error)}；写入结果需重新读取确认`,
        "possible",
      );
    throw error;
  } finally {
    try {
      await handle?.close();
    } finally {
      if (staged) {
        try {
          await files.file("unlink", [temporary]);
        } catch (error) {
          throw new SshOperationError(
            "SSH_FILE_TEMPORARY_CLEANUP_FAILED",
            `临时文件清理失败：${temporary}；${String(error)}`,
            publishing ? "possible" : "none",
          );
        }
      }
    }
  }
}
