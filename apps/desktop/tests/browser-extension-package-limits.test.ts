import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import {
  extractZip,
  ZipLimitError,
} from "../src/main/extensions/skill-package";

let root: string, archive: Buffer;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "extension-package-limits-"));
  const zip = new JSZip();
  zip.file(
    "manifest.json",
    JSON.stringify({
      manifest_version: 3,
      name: "Large fixture",
      version: "1.0",
    }),
  );
  zip.file("rules.json", Buffer.alloc(60 * 1024 * 1024));
  archive = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 1 },
  });
}, 10000);
afterAll(async () => {
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
});
it("keeps the existing 50 MB limit for ordinary skill packages", async () => {
  const path = join(root, "skill.zip");
  await writeFile(path, archive);
  await expect(
    extractZip(path, join(root, "skill"), new AbortController().signal),
  ).rejects.toBeInstanceOf(ZipLimitError);
});
