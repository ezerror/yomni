import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

async function inspect(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
async function snapshot(path: string) {
  const info = await inspect(path);
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1) return;
  const bytes = await readFile(path);
  const data = bytes.toString("utf8");
  // Never turn a non-text file into a lossy UTF-8 rewrite.
  if (!bytes.equals(Buffer.from(data))) return;
  return data;
}

async function replace(
  path: string,
  before: string | null,
  after: string | null,
) {
  if (before === after) return;
  const temp = path + "." + randomUUID();
  try {
    if (after !== null)
      await writeFile(temp, after, { flag: "wx", mode: 0o600 });
    if ((await snapshot(path)) !== before)
      throw new Error("Project rules changed while updating. Retry this turn.");
    if (after === null) await unlink(path);
    else await rename(temp, path);
  } finally {
    if (after !== null) await unlink(temp).catch(() => {});
  }
}

// Only standalone, adjacent pairs of marker lines delimit a managed block.
// A different tool's namespace and unpaired markers are ordinary user text.
export function folderRules(namespace: string) {
  const begin = "<!-- " + namespace + ":begin -->",
    end = "<!-- " + namespace + ":end -->";
  function range(text: string) {
    let start: number | undefined, pair: [number, number] | undefined;
    for (const match of text.matchAll(/^[^\r\n]+/gm)) {
      if (match[0] === begin) start = match.index;
      if (match[0] === end && start !== undefined) {
        pair = [start, match.index + end.length];
        start = undefined;
      }
    }
    return pair;
  }
  return async function write(
    cwd: string,
    path: string,
    source: string,
    previousSource?: string,
  ) {
    const parts = path.split(/[\\/]/);
    if (parts.some((p) => !p || p === ".." || p === "." || p.includes(":")))
      return;
    let dir = await realpath(cwd);
    const created: string[] = [];
    const file = join(dir, ...parts);
    for (const part of parts.slice(0, -1)) {
      dir = join(dir, part);
      const info = await inspect(dir);
      if (info && !info.isDirectory()) return;
      if (!info) {
        await mkdir(dir, { mode: 0o700 });
        created.unshift(dir);
      }
    }
    const previous = await snapshot(file);
    if (previous === undefined) return;
    const raw = previous ?? "";
    const nl = raw.includes("\r\n") ? "\r\n" : "\n";
    const content = source.replaceAll(begin, "").replaceAll(end, "");
    const block = begin + nl + content + nl + end;
    // Temporary rules only own a previous block if the content is still
    // the exact text that was supplied. Leave a user's edited block intact.
    const candidate = range(raw);
    const span =
      candidate &&
      (previousSource === undefined ||
        raw.slice(...candidate) === begin + nl + previousSource + nl + end)
        ? candidate
        : undefined;
    const prefix = span ? raw.slice(0, span[0]) : raw;
    const suffix = span ? raw.slice(span[1]) : "";
    const separator = prefix && !prefix.endsWith("\n") ? nl : "";
    const insertion =
      separator +
      block +
      (suffix.startsWith("\n") || suffix.startsWith("\r\n") ? "" : nl);
    const target = prefix + insertion + suffix;
    await replace(file, previous, target);
    return async () => {
      const resolved = await realpath(dirname(file)).catch(() => undefined);
      if (
        !resolved ||
        (process.platform === "win32"
          ? resolved.toLowerCase() !== dir.toLowerCase()
          : resolved !== dir)
      )
        return;
      const now = await snapshot(file);
      if (now == null) return;
      // Preserve concurrent notes. Manual changes inside the block transfer
      // ownership to the writer, so never remove a changed block on close.
      const at = now.indexOf(insertion);
      if (at < 0 || at !== now.lastIndexOf(insertion)) return;
      const restored = now.slice(0, at) + now.slice(at + insertion.length);
      await replace(
        file,
        now,
        previous === null && !restored ? null : restored,
      );
      for (const d of created) await rmdir(d).catch(() => {});
    };
  };
}

const install = folderRules("yomni");
type Lease = {
  text: string | undefined;
  users: number;
  ready: Promise<(() => Promise<void>) | undefined>;
  done: Promise<void>;
  finish: () => void;
};
const active = new Map<string, Lease>();

// The file is shared by processes in this project. Runs with identical
// instructions can overlap. A different mode waits until the last reader exits.
export async function workspaceInstructions(
  cwd: string,
  path: string,
  text: string | undefined,
  signal: AbortSignal,
) {
  const file = join(await realpath(cwd), path);
  const key = process.platform === "win32" ? file.toLowerCase() : file;
  let lease = active.get(key);
  while (lease && (lease.text !== text || !lease.users)) {
    signal.throwIfAborted();
    const wait = lease.done;
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      void wait.then(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      });
    });
    lease = active.get(key);
  }
  signal.throwIfAborted();
  if (!lease) {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    lease = {
      text,
      done,
      finish,
      users: 0,
      ready: text ? install(cwd, path, text, text) : Promise.resolve(undefined),
    };
    active.set(key, lease);
  }
  const group = lease;
  group.users++;
  let released = false;
  async function release() {
    if (released) return;
    released = true;
    if (--group.users) return;
    try {
      const undo = await group.ready.catch(() => undefined);
      await undo?.();
    } finally {
      active.delete(key);
      group.finish();
    }
  }
  try {
    if (!(await group.ready) && text)
      throw new Error(
        "Check the CLI project rule file and folder before using goal mode.",
      );
    signal.throwIfAborted();
    return { release };
  } catch (error) {
    await release();
    throw error;
  }
}
