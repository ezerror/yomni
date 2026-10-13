import { it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { digest } from "../apps/desktop/src/main/plugins/plugin-package";
import { unpackBundledPlugins } from "../apps/desktop/src/main/plugins/bundled-plugin-packages";

it("ships the browser package and enables it in the default profile", async () => {
  const packages = fileURLToPath(
    new URL("../plugin-packages/", import.meta.url),
  );
  const lock = JSON.parse(await readFile(join(packages, "lock.json"), "utf8"));
  expect(
    lock.plugins.find((item: { id: string }) => item.id === "modera.browser"),
  ).toMatchObject({ directory: "browser", version: "0.1.1" });
  const defaults = await readFile(
    new URL("../config/default.yml", import.meta.url),
    "utf8",
  );
  expect(defaults).toContain("modera.browser: { enabled: true }");
  const root = await unpackBundledPlugins(
    packages,
    join(packages, "../../artifacts/bundled-plugins"),
    "0.1.0",
    ["modera.browser"],
  );
  const manifest = JSON.parse(
    await readFile(join(root, "browser/plugin.json"), "utf8"),
  );
  expect(manifest.id).toBe("modera.browser");
  expect(manifest.version).toBe("0.1.1");
  expect(
    manifest.tools.some(
      (tool: { id: string }) => tool.id === "browser_navigate",
    ),
  ).toBe(true);
  expect(await readFile(join(root, "browser", manifest.main))).not.toHaveLength(
    0,
  );
});

async function fixture(
  run: (root: string, packages: string, cache: string) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "modera-bundled-test-"));
  const packages = join(root, "packages"),
    cache = join(root, "cache");
  await mkdir(packages);
  const manifest = {
    apiVersion: 1,
    id: "modera.test",
    name: "Test",
    version: "1.0.0",
    main: "dist/index.cjs",
    permissions: [],
    frontends: { panel: { root: "dist/ui", entry: "index.html" } },
  };
  const files = Object.fromEntries(
    Object.entries({
      "plugin.json": JSON.stringify(manifest),
      "dist/index.cjs":
        "throw new Error('must never execute during extraction');",
      "dist/ui/index.html": "<main>test</main>",
      "dist/binary.wasm": Buffer.from([0, 255, 128, 1]),
    }).map(([path, bytes]) => [path, Buffer.from(bytes).toString("base64")]),
  );
  const bytes = gzipSync(
    JSON.stringify({
      format: 1,
      compatibility: {
        minHostVersion: "0.1.0",
        maxHostVersion: "0.2.0",
        platforms: ["any"],
      },
      files,
    }),
  );
  await writeFile(join(packages, "test.moderax"), bytes);
  await writeFile(
    join(packages, "lock.json"),
    JSON.stringify({
      format: 1,
      plugins: [
        {
          id: "modera.test",
          version: "1.0.0",
          directory: "test",
          package: "test.moderax",
          sha256: digest(bytes),
        },
      ],
    }),
  );
  try {
    await run(root, packages, cache);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("extracts binary assets without evaluating code and safely reuses the immutable cache", () =>
  fixture(async (_root, packages, cache) => {
    const root = await unpackBundledPlugins(packages, cache, "0.1.0");
    expect(await readFile(join(root, "test/dist/binary.wasm"))).toEqual(
      Buffer.from([0, 255, 128, 1]),
    );
    expect(await unpackBundledPlugins(packages, cache, "0.1.0")).toBe(root);
  }));

it("rejects modified package bytes before extraction", () =>
  fixture(async (_root, packages, cache) => {
    await writeFile(join(packages, "test.moderax"), "tampered");
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("digest mismatch");
  }));

it("rejects unknown selections, mismatched identities and incompatible hosts", () =>
  fixture(async (_root, packages, cache) => {
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0", ["modera.missing"]),
    ).rejects.toThrow("is missing");
    await expect(
      unpackBundledPlugins(packages, cache, "0.2.0"),
    ).rejects.toThrow("Incompatible");
    const lock = JSON.parse(
      await readFile(join(packages, "lock.json"), "utf8"),
    );
    lock.plugins[0].version = "2.0.0";
    await writeFile(join(packages, "lock.json"), JSON.stringify(lock));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("identity mismatch");
  }));

it("rejects unsafe inventory paths and duplicate plugin IDs", () =>
  fixture(async (_root, packages, cache) => {
    const lock = JSON.parse(
      await readFile(join(packages, "lock.json"), "utf8"),
    );
    lock.plugins[0].directory = "../escape";
    await writeFile(join(packages, "lock.json"), JSON.stringify(lock));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow();
    lock.plugins[0].directory = "test";
    lock.plugins.push({
      ...lock.plugins[0],
      directory: "other",
      package: "other.moderax",
    });
    await writeFile(join(packages, "lock.json"), JSON.stringify(lock));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("Duplicate");
  }));

it("rejects cache tampering and injected plugin directories", () =>
  fixture(async (_root, packages, cache) => {
    const root = await unpackBundledPlugins(packages, cache, "0.1.0");
    await mkdir(join(root, "injected"));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("Unexpected");
    await rm(join(root, "injected"), { recursive: true });
    await writeFile(join(root, "test/dist/binary.wasm"), "tampered");
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("content changed");
  }));

it("supports concurrent extraction into the same content-addressed cache", () =>
  fixture(async (_root, packages, cache) => {
    const roots = await Promise.all([
      unpackBundledPlugins(packages, cache, "0.1.0"),
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ]);
    expect(roots[0]).toBe(roots[1]);
  }));
