import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import {
  extractZip,
  ZipLimitError,
} from "../apps/desktop/src/main/extensions/skill-package";
import {
  BrowserExtensions,
  BROWSER_EXTENSION_LIMITS,
} from "../apps/desktop/src/main/web-preview/browser-extensions";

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
function session() {
  return {
    isPersistent: () => true,
    extensions: {
      getExtension: vi.fn(),
      loadExtension: vi.fn(),
      removeExtension: vi.fn(),
    },
  } as unknown as Electron.Session;
}
async function packageFile(zip: Buffer, name: string) {
  const header = Buffer.alloc(16);
  header.write("Cr24");
  header.writeUInt32LE(2, 4);
  const path = join(root, name);
  await writeFile(path, Buffer.concat([header, zip]));
  return path;
}
it("keeps the existing 50 MB limit for ordinary skill packages", async () => {
  const path = join(root, "skill.zip");
  await writeFile(path, archive);
  await expect(
    extractZip(path, join(root, "skill"), new AbortController().signal),
  ).rejects.toBeInstanceOf(ZipLimitError);
});
it("accepts a browser extension above 50 MB expanded and can cancel before loading", async () => {
  const ses = session(),
    approve = vi.fn(async () => false);
  const manager = new BrowserExtensions(join(root, "extensions"));
  await expect(
    manager.install(
      ses,
      { source: "crx", path: await packageFile(archive, "large.crx") },
      { approve },
    ),
  ).rejects.toThrow("cancelled");
  expect(approve).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Large fixture" }),
  );
  expect(ses.extensions.loadExtension).not.toHaveBeenCalled();
  expect(await readdir(join(root, "extensions"))).toEqual([]);
});
it("rejects an extension exceeding its own expanded limit with a safe actionable error", async () => {
  const oversized = Buffer.from(archive);
  let offset = 0;
  while (
    (offset = oversized.indexOf(
      Buffer.from([0x50, 0x4b, 0x01, 0x02]),
      offset,
    )) >= 0
  ) {
    const length = oversized.readUInt16LE(offset + 28);
    if (
      oversized.subarray(offset + 46, offset + 46 + length).toString() ===
      "rules.json"
    ) {
      oversized.writeUInt32LE(
        BROWSER_EXTENSION_LIMITS.expandedBytes + 1,
        offset + 24,
      );
      break;
    }
    offset += 4;
  }
  const manager = new BrowserExtensions(join(root, "oversized"));
  await expect(
    manager.install(session(), {
      source: "crx",
      path: await packageFile(oversized, "oversized.crx"),
    }),
  ).rejects.toMatchObject({
    name: "BrowserExtensionInstallError",
    message: "扩展解压后超过 256 MB。",
  });
});
