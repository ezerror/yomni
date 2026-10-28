import { profilePathsFromElectron } from "../../infrastructure/profile-paths";
import { app } from "electron";
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";

let pending = Promise.resolve();

/** Keep navigation failures out of public messages, retaining their original stack. */
export function recordNavigationFailure(
  command: string,
  error: unknown,
): Promise<void> {
  console.error("[Navigation] Command failed", command, error);
  const line =
    JSON.stringify({
      time: new Date().toISOString(),
      command,
      error: inspect(error, { depth: 4, customInspect: false }).slice(0, 16384),
    }) + "\n";
  pending = pending
    .then(async () => {
      const directory = join(
        profilePathsFromElectron(app.getPath("userData")).logs,
        "diagnostics",
      );
      const file = join(directory, "navigation.jsonl");
      await mkdir(directory, { recursive: true });
      const size = await stat(file).then(
        (entry) => entry.size,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return 0;
          throw error;
        },
      );
      if (size >= 1024 * 1024)
        await rename(file, join(directory, "navigation.previous.jsonl"));
      await appendFile(file, line, "utf8");
    })
    .catch((failure) => {
      console.error("[Navigation] Could not write diagnostic log", failure);
    });
  return pending;
}
