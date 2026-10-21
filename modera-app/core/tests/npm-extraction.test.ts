import { expect, it } from "vitest";
import { Header } from "tar";
import { mkdtemp, writeFile, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { extractRegularArchive } from "../apps/desktop/src/main/plugins/packages/npm-tarball";

it.each([
  { path: "../outside", type: "File" as const, size: 0 },
  {
    path: "package/link",
    type: "SymbolicLink" as const,
    linkpath: "../../outside",
    size: 0,
  },
])(
  "rejects $type with unsafe paths or links before creating the extraction directory",
  async (entry) => {
    const root = await mkdtemp(join(tmpdir(), "pal-extraction-"));
    try {
      const header = new Header(entry);
      header.encode();
      const archive = join(root, "package.tgz");
      await writeFile(
        archive,
        Buffer.concat([header.block!, Buffer.alloc(1024)]),
      );
      const destination = join(root, "output");
      await expect(extractRegularArchive(archive, destination)).rejects.toThrow(
        /Unsafe plugin archive path|links and special entries/,
      );
      await expect(access(destination)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      const path = relative(tmpdir(), root);
      if (
        !path.startsWith("pal-extraction-") ||
        isAbsolute(path) ||
        path.includes("..")
      )
        throw new Error("Unsafe test cleanup");
      await rm(root, { recursive: true, force: true });
    }
  },
);
