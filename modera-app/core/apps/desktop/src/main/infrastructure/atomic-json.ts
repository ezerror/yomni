import { mkdir, readFile, rename, writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { dirname } from "node:path";

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporaryPath, path);
        return;
      } catch (error) {
        // Windows readers/indexers may briefly deny replacement. Never delete the original.
        const code = (error as NodeJS.ErrnoException).code;
        if (
          process.platform !== "win32" ||
          !["EPERM", "EBUSY", "EACCES"].includes(code ?? "") ||
          attempt >= 5
        )
          throw error;
        await delay(20 * 2 ** attempt);
      }
    }
  } finally {
    await unlink(temporaryPath).catch(() => {});
  }
}
