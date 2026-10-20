import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadStoreExtension } from "../apps/desktop/src/main/web-preview/browser-store-download";

const upstream = vi.hoisted(() => ({ downloadExtension: vi.fn() }));
vi.mock("electron-chrome-web-store", () => upstream);
const roots: string[] = [];
const session = { fetch: vi.fn() };
afterEach(async () => {
  upstream.downloadExtension.mockReset();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "browser-store-"));
  roots.push(root);
  const target = join(root, "extension");
  upstream.downloadExtension.mockImplementation(async (_id, staging) => {
    const path = join(staging, "id", "1.0_0");
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "manifest.json"), "{}");
    return path;
  });
  return { root, target };
}
it("promotes an upstream package into host storage and removes staging", async () => {
  const { root, target } = await fixture();
  await downloadStoreExtension("a".repeat(32), target, session);
  expect(upstream.downloadExtension).toHaveBeenCalledWith(
    "a".repeat(32),
    `${target}.store`,
    { fetch: expect.any(Function) },
  );
  expect(await readFile(join(target, "manifest.json"), "utf8")).toBe("{}");
  expect(await readdir(root)).toEqual(["extension"]);
});
it("discards a download cancelled while upstream was running", async () => {
  const { root, target } = await fixture();
  const controller = new AbortController();
  const download = upstream.downloadExtension.getMockImplementation()!;
  upstream.downloadExtension.mockImplementation(async (...args) => {
    const path = await download(...args);
    controller.abort();
    return path;
  });
  await expect(
    downloadStoreExtension("a".repeat(32), target, session, controller.signal),
  ).rejects.toThrow();
  expect(await readdir(root)).toEqual([]);
});
it("cleans partial upstream packages on failure", async () => {
  const { root, target } = await fixture();
  upstream.downloadExtension.mockImplementation(async (_id, staging) => {
    await mkdir(staging, { recursive: true });
    throw new Error("Network failed");
  });
  await expect(
    downloadStoreExtension("a".repeat(32), target, session),
  ).rejects.toThrow("Network failed");
  expect(await readdir(root)).toEqual([]);
});

it("routes requests through the owning session with cancellation", async () => {
  const { target } = await fixture();
  const controller = new AbortController();
  const download = upstream.downloadExtension.getMockImplementation()!;
  const fetch = vi.fn(
    async (_url: string | Request, _init?: RequestInit) =>
      new Response("package"),
  );
  upstream.downloadExtension.mockImplementation(
    async (id, staging, options) => {
      await options.fetch(new URL("https://clients2.google.com/package"));
      controller.abort();
      expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
      return download(id, staging);
    },
  );
  await expect(
    downloadStoreExtension(
      "a".repeat(32),
      target,
      { fetch },
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(fetch).toHaveBeenCalledWith("https://clients2.google.com/package", {
    signal: expect.any(AbortSignal),
  });
});
