import { lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";

/** Removes only reserved cache members, never plugin storage or imported source. */
export async function pruneInstallationCache(options: {
  root: string;
  generations: ReadonlySet<string>;
  archives: ReadonlySet<string>;
  signal: AbortSignal;
}) {
  for (const [name, retained, pattern] of [
    ["installations", options.generations, /^[a-f0-9]{64}$/],
    ["downloads", options.archives, /^[a-f0-9]{64}\.tgz$/],
  ] as const) {
    options.signal.throwIfAborted();
    const directory = resolve(options.root, name);
    await mkdir(directory, { recursive: true });
    if ((await lstat(directory)).isSymbolicLink())
      throw new Error("Installation cache must not be a link");
    const root = await realpath(directory);
    for (const entry of await readdir(root, { withFileTypes: true })) {
      options.signal.throwIfAborted();
      const discarded = /^\.discarded-[a-f0-9-]{36}$/.test(entry.name);
      const staging =
        name === "installations" &&
        /^\.(?:prepare|offline|candidate)-[a-z0-9]{6}$/i.test(entry.name);
      if (
        !discarded &&
        !staging &&
        (!pattern.test(entry.name) ||
          retained.has(entry.name.replace(/\.tgz$/, "")))
      )
        continue;
      const target = resolve(root, entry.name);
      const inside = relative(root, target);
      if (
        inside !== entry.name ||
        isAbsolute(inside) ||
        inside.startsWith("..")
      )
        throw new Error("Unsafe installation cache target");
      const info = await lstat(target);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()))
        continue;
      // Renaming first leaves a complete generation if Windows still holds it.
      const trash = discarded
        ? target
        : join(root, `.discarded-${randomUUID()}`);
      if (
        relative(root, trash).startsWith("..") ||
        isAbsolute(relative(root, trash))
      )
        throw new Error("Unsafe installation cache cleanup");
      try {
        if (!discarded) await rename(target, trash);
        await rm(trash, { recursive: true, force: true });
      } catch (error) {
        if (
          !["EBUSY", "EPERM", "EACCES", "ENOENT"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          throw error;
      }
    }
  }
}
