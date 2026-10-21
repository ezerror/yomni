import { it, expect } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  symlink,
  rm,
} from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { pruneInstallationCache } from "../apps/desktop/src/main/plugins/packages/installation-cache";

it("prunes reserved unreferenced cache entries without following links or touching the pnpm store", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-cache-cleanup-"));
  try {
    const cache = join(root, "cache"),
      installs = join(cache, "installations");
    const keep = "1".repeat(64),
      remove = "2".repeat(64),
      linked = "3".repeat(64);
    for (const path of [
      join(installs, keep),
      join(installs, remove),
      join(installs, ".prepare-ABC123"),
      join(cache, "downloads"),
      join(cache, "cache/v11"),
      join(root, "external"),
    ])
      await mkdir(path, { recursive: true });
    await writeFile(join(root, "external/keep.txt"), "external source");
    await writeFile(join(cache, "cache/v11/keep.txt"), "pnpm cache");
    await writeFile(
      join(cache, "downloads", keep + ".tgz"),
      "retained archive",
    );
    await writeFile(
      join(cache, "downloads", remove + ".tgz"),
      "unused archive",
    );
    await symlink(
      join(root, "external"),
      join(installs, linked),
      process.platform === "win32" ? "junction" : "dir",
    );
    await pruneInstallationCache({
      root: cache,
      generations: new Set([keep]),
      archives: new Set([keep]),
      signal: new AbortController().signal,
    });
    expect((await stat(join(installs, keep))).isDirectory()).toBe(true);
    await expect(stat(join(installs, remove))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(join(installs, ".prepare-ABC123"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );
    await expect(
      stat(join(cache, "downloads", remove + ".tgz")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(root, "external/keep.txt"), "utf8")).toBe(
      "external source",
    );
    expect(await readFile(join(cache, "cache/v11/keep.txt"), "utf8")).toBe(
      "pnpm cache",
    );
  } finally {
    const inside = relative(tmpdir(), root);
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe cache test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});
