import { BrowserWindow, dialog } from "electron";
import * as local from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import * as workspace from "@anypal/plugin-sdk/workspace-fs";
import {
  basename as sourceName,
  isRemotePath,
} from "@anypal/plugin-sdk/workspace-path";
import type { PluginCommandExecution } from "@anypal/contracts";

type Input = { path: string; expectedVersion: string; content?: string };
const identity = (info: Awaited<ReturnType<typeof local.stat>>) =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
const conflict = () => new Error("文件已被其他程序修改，请重新打开后再保存");

/** The picker approves one exact destination for this invocation, never a directory grant. */
export async function saveFileAs(
  input: Input,
  execution: PluginCommandExecution,
  signal: AbortSignal,
  authorize: () => Promise<string>,
) {
  const parentWindow = BrowserWindow.getFocusedWindow();
  if (!parentWindow) throw new Error("Active window unavailable");
  const check = () => {
    signal.throwIfAborted();
    if (parentWindow.isDestroyed()) throw new Error("Window closed");
  };
  const source = await authorize();
  check();
  const zh = execution.request.locale.startsWith("zh");
  const picked = await dialog.showSaveDialog(parentWindow, {
    title: zh ? "另存为" : "Save as",
    defaultPath: isRemotePath(source) ? sourceName(source) : source,
    properties: ["createDirectory"],
  });
  check();
  if (picked.canceled || !picked.filePath) return { saved: false };
  const directory = await local.realpath(dirname(picked.filePath));
  const target = join(directory, basename(picked.filePath));
  const inspectTarget = async () => {
    try {
      const info = await local.lstat(target);
      if (!info.isFile() || info.isSymbolicLink())
        throw new Error("Save target must be a regular file");
      return info;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  };
  const original = await inspectTarget();
  if (original) {
    const decision = await dialog.showMessageBox(parentWindow, {
      type: "warning",
      title: zh ? "替换文件" : "Replace file",
      message: zh
        ? `“${basename(target)}”已存在，是否替换？`
        : `“${basename(target)}” already exists. Replace it?`,
      buttons: zh ? ["取消", "替换"] : ["Cancel", "Replace"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    check();
    if (decision.response !== 1) return { saved: false };
  }
  if ((await authorize()) !== source) throw conflict();
  const before = await workspace.stat(source);
  const sourceIdentity = (info: typeof before) =>
    isRemotePath(source)
      ? `${info.size}:${info.mtimeMs}:${info.mode}`
      : identity(info);
  if (!before.isFile()) throw new Error("Only regular files can be saved");
  let expectedHash: string | undefined;
  if (input.expectedVersion.startsWith("{")) {
    const expected = JSON.parse(input.expectedVersion);
    if (
      !isRemotePath(source) ||
      expected.exists !== true ||
      expected.size !== before.size ||
      expected.mtimeMs !== before.mtimeMs ||
      expected.mode !== before.mode ||
      !/^[a-f0-9]{64}$/.test(expected.sha256)
    )
      throw conflict();
    expectedHash = expected.sha256;
  } else if (input.expectedVersion !== `${before.mtimeMs}:${before.size}`)
    throw conflict();
  if (
    input.content !== undefined &&
    (typeof input.content !== "string" ||
      Buffer.byteLength(input.content) > 10 * 1024 * 1024)
  )
    throw new Error("Invalid content or exceeds 10 MiB");
  const temporary = join(directory, `.${basename(target)}.${randomUUID()}.tmp`);
  let reader: Awaited<ReturnType<typeof workspace.open>> | undefined;
  let writer: Awaited<ReturnType<typeof local.open>> | undefined;
  try {
    check();
    reader = await workspace.open(source, "r");
    const opened = await reader.stat();
    if (sourceIdentity(opened) !== sourceIdentity(before)) throw conflict();
    writer = await local.open(temporary, "wx", original?.mode ?? 0o600);
    const hash = expectedHash ? createHash("sha256") : undefined;
    const bytes = Buffer.alloc(1024 * 1024);
    let offset = 0;
    while (offset < before.size) {
      check();
      const { bytesRead } = await reader.read(
        bytes,
        0,
        Math.min(bytes.length, before.size - offset),
        offset,
      );
      if (!bytesRead) throw conflict();
      hash?.update(bytes.subarray(0, bytesRead));
      if (input.content === undefined)
        await writer.writeFile(bytes.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (expectedHash && hash!.digest("hex") !== expectedHash) throw conflict();
    if (sourceIdentity(await reader.stat()) !== sourceIdentity(before))
      throw conflict();
    if (input.content !== undefined)
      await writer.writeFile(input.content, "utf8");
    await writer.sync();
    await writer.close();
    writer = undefined;
    await reader.close();
    reader = undefined;
    check();
    if (
      (await authorize()) !== source ||
      sourceIdentity(await workspace.stat(source)) !== sourceIdentity(before)
    )
      throw conflict();
    if ((await local.realpath(dirname(picked.filePath))) !== directory)
      throw new Error("Save directory changed");
    const current = await inspectTarget();
    if (
      original
        ? !current || identity(current) !== identity(original)
        : !!current
    )
      throw conflict();
    check();
    if (original) await local.rename(temporary, target);
    else {
      try {
        await local.link(temporary, target); // Atomic no-overwrite creation.
      } catch (error) {
        if (
          !["ENOTSUP", "EOPNOTSUPP", "EPERM", "EINVAL"].includes(
            String((error as NodeJS.ErrnoException).code),
          )
        )
          throw error;
        check();
        await local.copyFile(temporary, target, 1); // COPYFILE_EXCL on filesystems without hard links.
      }
    }
    const saved = await local.stat(target);
    check();
    const sourceReplaced =
      !isRemotePath(source) &&
      (process.platform === "win32"
        ? source.toLowerCase() === target.toLowerCase()
        : source === target);
    return {
      saved: true,
      sourceReplaced,
      version: `${saved.mtimeMs}:${saved.size}`,
      size: saved.size,
    };
  } finally {
    await reader?.close().catch(() => {});
    await writer?.close().catch(() => {});
    await local.unlink(temporary).catch(() => {});
  }
}
