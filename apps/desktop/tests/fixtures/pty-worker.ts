import { mkdtemp, mkdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { bundleMainWorkers } from "../../build/main-workers";

export function ptyWorker() {
  let root: string;
  let file: string;
  beforeAll(async () => {
    if (process.platform !== "win32") return;
    const temp = resolve("artifacts/test-temp");
    await mkdir(temp, { recursive: true });
    root = await mkdtemp(join(temp, "pty-worker-"));
    const bundle = await bundleMainWorkers();
    const entry = bundle.outputFiles.find(
      (output) => basename(output.path) === "pty-host.worker.cjs",
    );
    if (!entry) throw new Error("Missing PTY worker build");
    file = join(root, basename(entry.path));
    await writeFile(file, entry.contents);
  });
  afterAll(async () => {
    if (file) await unlink(file);
    if (root) await rmdir(root);
  });
  return () => file;
}
