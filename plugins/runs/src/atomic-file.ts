import {
  mkdir,
  rename,
  unlink,
  writeFile,
} from "@anypal/plugin-sdk/workspace-fs";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { dirname } from "@anypal/plugin-sdk/workspace-path";

export function isWindowsReplacementConflict(error: unknown) {
  const cause = error as NodeJS.ErrnoException | null;
  return (
    process.platform === "win32" &&
    cause?.syscall === "rename" &&
    ["EPERM", "EBUSY", "EACCES"].includes(cause.code ?? "")
  );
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
    await unlink(temporaryPath).catch(() => {});
  }
}
