import { join } from "@yomni/plugin-sdk/workspace-path";
import { fileCommand, lstat, readdir, mkdir } from "./files";

/** Exclusive copies never overwrite existing files or follow directory links. */
export async function copyEntry(
  source: string,
  target: string,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const info = await lstat(source);
  if (info.isSymbolicLink()) throw new Error("暂不复制符号链接");
  if (info.isDirectory()) {
    await mkdir(target);
    for (const entry of await readdir(source, { withFileTypes: true }))
      await copyEntry(
        join(source, entry.name),
        join(target, entry.name),
        signal,
      );
  } else if (info.isFile()) {
    await fileCommand("yomni.fs.write", {
      operation: "copyFile",
      path: source,
      target,
    });
  } else throw new Error("只能复制普通文件和文件夹");
}
