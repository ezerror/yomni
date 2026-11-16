import { expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BrowserExtensionNativePort,
  NativeBrowserExtension,
} from "@yomni/contracts";
import { BrowserExtensions } from "../src/extensions/browser-extensions";
import { BrowserExtensionActions } from "../src/extensions/actions";
import { networkFetch } from "@yomni/plugin-sdk/network-transport";
import JSZip from "jszip";

it("owns installation, enabled and pinned state across activation and removes its own package", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-browser-extensions-"));
  const loaded = new Map<string, NativeBrowserExtension>();
  const native: BrowserExtensionNativePort & { fetch: typeof fetch } = {
    loaded: async () => [...loaded.values()],
    load: async (directory) => {
      const manifest = JSON.parse(
        await readFile(join(directory, "manifest.json"), "utf8"),
      );
      const extension = {
        id: "a".repeat(32),
        name: manifest.name,
        version: manifest.version,
        manifest,
      };
      loaded.set(extension.id, extension);
      return extension;
    },
    unload: async (id) => {
      loaded.delete(id);
    },
    fetch,
  };
  try {
    const source = join(root, "source");
    await mkdir(source);
    await writeFile(
      join(source, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "Fixture",
        version: "1.0",
        permissions: ["storage"],
      }),
    );
    const storage = join(root, "owner", "extensions");
    let owner = new BrowserExtensions(storage);
    const installed = await owner.install(
      native,
      { source: "directory", path: source },
      { approve: async () => true },
    );
    const id = installed[0]!.id;
    expect(installed).toMatchObject([{ id, enabled: true, loaded: true }]);
    await owner.setPinned(native, id, true);
    await owner.setEnabled(native, id, false);
    expect(loaded.size).toBe(0);
    owner = new BrowserExtensions(storage);
    expect(await owner.list(native)).toMatchObject([
      { id, pinned: true, enabled: false, loaded: false },
    ]);
    await owner.setEnabled(native, id, true);
    loaded.clear();
    owner = new BrowserExtensions(storage);
    expect(await owner.list(native)).toMatchObject([
      { id, pinned: true, enabled: true, loaded: true },
    ]);
    expect(await owner.remove(native, id)).toEqual([]);
    expect(loaded.size).toBe(0);
    expect(
      JSON.parse(await readFile(join(source, "manifest.json"), "utf8")),
    ).toMatchObject({ name: "Fixture" });
    expect(
      JSON.parse(await readFile(join(storage, "installed.json"), "utf8")),
    ).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("downloads a store CRX through the declared network fetch adapter before native loading", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-browser-store-network-"));
  const archive = new JSZip();
  archive.file(
    "manifest.json",
    JSON.stringify({
      manifest_version: 3,
      name: "Network fixture",
      version: "1.0",
    }),
  );
  const header = Buffer.alloc(16);
  header.write("Cr24");
  header.writeUInt32LE(2, 4);
  const packageBytes = Buffer.concat([
    header,
    await archive.generateAsync({ type: "nodebuffer" }),
  ]);
  const requested: string[] = [];
  const transport = {
    apiVersion: 1,
    async *stream(_method: string, request: unknown) {
      requested.push((request as { url: string }).url);
      yield { type: "headers", status: 200, statusText: "OK", headers: [] };
      yield { type: "chunk", bytes: new Uint8Array(packageBytes) };
    },
    async call() {
      throw new Error("Use stream");
    },
    async *subscribe() {},
  };
  try {
    let extension: NativeBrowserExtension | undefined;
    const native = {
      loaded: async () => (extension ? [extension] : []),
      load: async (directory: string) => {
        const manifest = JSON.parse(
          await readFile(join(directory, "manifest.json"), "utf8"),
        );
        return (extension = {
          id: "a".repeat(32),
          name: manifest.name,
          version: manifest.version,
          manifest,
        });
      },
      unload: async () => {
        extension = undefined;
      },
      fetch: networkFetch(transport),
    };
    const owner = new BrowserExtensions(join(root, "extensions"));
    expect(
      await owner.install(
        native,
        { source: "store", id: "a".repeat(32) },
        { approve: async () => true },
      ),
    ).toMatchObject([{ name: "Network fixture", loaded: true }]);
    expect(new URL(requested[0]!).hostname).toBe("clients2.google.com");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("leaves local extension management available without an optional network provider", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-browser-no-network-"));
  const lifetime = new AbortController();
  const host = {
    storagePath: root,
    signal: lifetime.signal,
    lifetime: { defer() {}, finalize() {} },
    webPages: { execute: async () => [] },
  };
  try {
    const actions = new BrowserExtensionActions(host as never);
    expect(
      await actions.command(
        { type: "extensions-state" },
        { sessionId: "s", runId: "r", signal: lifetime.signal },
      ),
    ).toEqual([]);
  } finally {
    lifetime.abort();
    await rm(root, { recursive: true, force: true });
  }
});
