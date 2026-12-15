import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { AcpDialect } from "./acp-runtime";

const opens = new Map<string, Promise<void>>();
const prefix =
  "---\ndescription: Yomni execution mode\nalwaysApply: true\n---\n";
const generated = /^yomni-execution-([a-f0-9]{32})-[a-f0-9-]{36}\.mdc$/;
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

async function inspect(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
async function removeOwned(file: string, hash: string, stale = false) {
  const info = await inspect(file);
  if (!info?.isFile() || (stale && Date.now() - info.mtimeMs < 600_000)) return;
  const text = await readFile(file, "utf8");
  if (text.startsWith(prefix) && digest(text) === hash) await unlink(file);
}

type AroundOpen = NonNullable<
  NonNullable<AcpDialect["extensions"]>["aroundOpen"]
>;

// Cursor reads rules on the first session open of each process. Serialize
// ordinary opens too, so they cannot inherit another chat's temporary rule.
export const withCursorOpeningRule: AroundOpen = async (
  { cwd, instructions, signal, cleanupFailed },
  open,
) => {
  const root = await realpath(cwd);
  const key = process.platform === "win32" ? root.toLowerCase() : root;
  const prior = opens.get(key) ?? Promise.resolve();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  opens.set(key, pending);
  await prior;
  const created: string[] = [];
  let written: { path: string; hash: string } | undefined;
  try {
    signal.throwIfAborted();
    const cursor = join(root, ".cursor"),
      rules = join(cursor, "rules");
    for (const dir of [cursor, rules]) {
      const info = await inspect(dir);
      if (info?.isDirectory()) continue;
      if (!instructions) return await open();
      if (info)
        throw new Error("Cursor rules require a local project directory.");
      await mkdir(dir);
      created.push(dir);
    }
    for (const name of await readdir(rules)) {
      const hash = generated.exec(name)?.[1];
      if (hash)
        await removeOwned(join(rules, name), hash, true).catch(cleanupFailed);
    }
    if (instructions) {
      const content = prefix + instructions + "\n";
      const hash = digest(content);
      const path = join(
        rules,
        "yomni-execution-" + hash + "-" + randomUUID() + ".mdc",
      );
      await writeFile(path, content, { flag: "wx", mode: 0o600 });
      written = { path, hash };
    }
    signal.throwIfAborted();
    return await open();
  } finally {
    try {
      if (written)
        await removeOwned(written.path, written.hash).catch(cleanupFailed);
      for (const dir of created.reverse())
        await rmdir(dir).catch((error) => {
          if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code))
            cleanupFailed();
        });
    } finally {
      if (opens.get(key) === pending) opens.delete(key);
      release();
    }
  }
};
