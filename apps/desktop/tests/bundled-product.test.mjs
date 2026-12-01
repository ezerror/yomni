import { it, expect } from "vitest";
import { mkdtemp, rm, writeFile, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  productFixture,
  installerFixture,
} from "./fixtures/bundled-product.mjs";
import {
  selectBundledPlugins,
  stageBundledPlugins,
  verifyBundledProduct,
} from "../tools/distribution/bundled-product.mjs";
import { inspectInstaller } from "../tools/distribution/installer-inventory.mjs";

async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "yomni-bundled-product-"));
  try {
    await run(await productFixture(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("derives and verifies a product subset from the same lock without source or downloads", () =>
  withFixture(async (f) => {
    await writeFile(join(f.packages, "unselected.yomni.tgz"), "old archive");
    const staged = join(f.root, "staged");
    const selected = await stageBundledPlugins(
      f.packages,
      f.config,
      staged,
      "0.1.0",
      join(f.root, "stage-cache"),
    );
    expect(selected).toEqual(f.lock);
    expect(
      JSON.parse(await readFile(join(staged, "lock.json"), "utf8")),
    ).toEqual(f.lock);
    expect((await readdir(staged)).sort()).toEqual(
      ["lock.json", ...selected.plugins.map((plugin) => plugin.directory)].sort(),
    );
    const actual = await verifyBundledProduct(f.product, selected);
    expect(actual.bundledPlugins).toEqual([
      { id: "yomni.fixture", version: "0.1.0" },
    ]);
    expect(() =>
      selectBundledPlugins(f.lock, {
        profiles: { default: { plugins: { missing: {} } } },
      }),
    ).toThrow("missing");
  }));

it("rejects changed provenance, invalid composition and unexpected package files", () =>
  withFixture(async (f) => {
    const expected = structuredClone(f.lock);
    expected.plugins[0].source.commit = "b".repeat(40);
    await expect(verifyBundledProduct(f.product, expected)).rejects.toThrow(
      "source lock",
    );
    await writeFile(
      join(f.product, "resources/plugins/extra.yomni.tgz"),
      "extra",
    );
    await expect(verifyBundledProduct(f.product)).rejects.toThrow(
      "Unexpected file",
    );
  }));

it("refuses corrupt source packages before producing a product lock", () =>
  withFixture(async (f) => {
    await writeFile(join(f.packages, f.entry.package), "corrupt");
    await expect(
      stageBundledPlugins(
        f.packages,
        f.config,
        join(f.root, "staged"),
        "0.1.0",
        join(f.root, "cache"),
      ),
    ).rejects.toThrow();
    await expect(readFile(join(f.root, "staged/lock.json"))).rejects.toThrow();
  }));

it.runIf(process.platform === "win32")(
  "verifies actual installer archives and rejects duplicate members and altered package bytes",
  () =>
    withFixture(async (f) => {
      let installer = await installerFixture(f);
      expect(
        (await inspectInstaller(await readFile(installer), f.lock)).lock,
      ).toEqual(f.lock);
      installer = await installerFixture(f, ["resources/plugins/lock.json"]);
      await expect(
        inspectInstaller(await readFile(installer), f.lock),
      ).rejects.toThrow(/duplicated|inventory/);
      await writeFile(
        join(f.product, "resources/plugins", f.entry.directory, "package.json"),
        "corrupt",
      );
      installer = await installerFixture(f);
      await expect(
        inspectInstaller(await readFile(installer), f.lock),
      ).rejects.toThrow();
    }),
);
