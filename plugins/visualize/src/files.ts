import { lstat, realpath } from "@anypal/plugin-sdk/workspace-fs";
import { join, isAbsolute } from "@anypal/plugin-sdk/workspace-path";
import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
export async function imagePath(
  workspace: string,
  path: string,
  directory = false,
) {
  if (
    typeof path !== "string" ||
    !path ||
    isAbsolute(path) ||
    path.length > 2000
  )
    throw new Error("IMAGE_PATH_INVALID");
  const parts = path.split(/[\\/]/);
  if (
    parts.some(
      (p) =>
        !p ||
        p === "." ||
        p === ".." ||
        p.toLowerCase() === ".git" ||
        /[:\x00-\x1f<>"|?*]/.test(p) ||
        /[. ]$/.test(p) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
    )
  )
    throw new Error("IMAGE_PATH_INVALID");
  let target = await realpath(workspace);
  for (let i = 0; i < parts.length; i++) {
    target = join(target, parts[i]!);
    const info = await lstat(target);
    if (
      info.isSymbolicLink() ||
      (i < parts.length - 1 || directory ? !info.isDirectory() : !info.isFile())
    )
      throw new Error("IMAGE_PATH_UNSAFE");
  }
  return target;
}

/** Reads a bounded snapshot from one open file handle, rejecting truncation or growth. */
export async function readExactFile(
  reader: {
    read(
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
    ): Promise<{ bytesRead: number }>;
  },
  size: number,
  changedMessage: string,
): Promise<Buffer> {
  const buffer = Buffer.alloc(size + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await reader.read(
      buffer,
      offset,
      buffer.length - offset,
      offset,
    );
    if (!bytesRead) break;
    offset += bytesRead;
  }
  if (offset !== size) throw new Error(changedMessage);
  return buffer.subarray(0, size);
}

/** Replace a text file without truncating the previous version on a failed write. */
export async function writeAtomicText(
  path: string,
  text: string,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, text, { encoding: "utf8", flag: "wx" });
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporaryPath, path);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          process.platform !== "win32" ||
          !["EPERM", "EBUSY", "EACCES"].includes(code ?? "") ||
          attempt >= 9
        )
          throw error;
        await delay(Math.min(200, 20 * 2 ** attempt));
      }
    }
  } finally {
    await rm(temporaryPath).catch(() => {});
  }
}
