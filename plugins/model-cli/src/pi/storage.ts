import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function piStoragePath(storage: string): Promise<string> {
  // Pi sessions and local extensions can contain absolute paths. Keep the
  // former plugin's data at its original location when adopting it.
  const legacy = join(dirname(storage), "yomni.pi-agent");
  try {
    if ((await lstat(legacy)).isDirectory()) return legacy;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return join(storage, "pi");
}
