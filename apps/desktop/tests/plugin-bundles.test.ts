import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  parsePluginPackage,
  parsePluginManifest,
  type PluginSource,
} from "@yomni/plugin-host";
import { resolveBundleMembers, type PluginManifest } from "@yomni/contracts";
import { PluginService } from "../src/main/plugins/plugin-service";
import { PluginMarket } from "../src/main/plugins/plugin-market";
import { offlineFixture } from "./fixtures/offline-package.mjs";
import { fixtureRegistry } from "./fixtures/npm-market";

const close: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const action of close.splice(0).reverse()) await action();
});
function manifest(id: string, bundle?: string[]): PluginManifest {
  return parsePluginManifest({
    id,
    name: id,
    apiVersion: 1,
    version: "1.0.0",
    permissions: [],
    ...(bundle
      ? { bundle: { members: bundle.map((id) => ({ id, version: "1.0.0" })) } }
      : { main: "index.cjs", declarations: {} }),
  });
}
async function setup(manifests: PluginManifest[], directory?: string) {
  const root =
    directory ?? (await mkdtemp(join(tmpdir(), "yomni-bundle-state-")));
  const sources: PluginSource[] = manifests.map((manifest) => ({
    manifest,
    load: async () => ({ activate: async () => ({}) }),
  }));
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    sources,
  );
  await service.initialize();
  close.push(() => service.close());
  const enabled = (id: string) =>
    service.list(null).plugins.find((item) => item.manifest.id === id)?.enabled;
  return { root, service, enabled };
}
it("a bundle declares composition without a backend, frontend or inherited permissions", () => {
  const pkg = {
    name: "test-bundle",
    type: "module",
    version: "1.0.0",
    yomni: {
      id: "test.bundle",
      runtime: "bundle",
      apiVersion: 1,
      manifest: "./yomni-manifest.json",
    },
  };
  const declaration = {
    title: "Bundle",
    bundle: { members: [{ id: "test.child", version: "1.0.0" }] },
  };
  expect(parsePluginPackage(pkg, declaration).manifest.main).toBe("");
  expect(() =>
    parsePluginPackage(pkg, { ...declaration, permissions: ["yomni.fs.read"] }),
  ).toThrow(/composition/);
  expect(() =>
    parsePluginPackage(pkg, {
      ...declaration,
      bundle: {
        members: [
          { id: "test.child", version: "1.0.0", packageName: "test-child" },
        ],
      },
    }),
  ).toThrow(/production dependency/);
  expect(() =>
    parsePluginPackage(pkg, {
      ...declaration,
      bundle: { members: [{ id: "test.bundle", version: "1.0.0" }] },
    }),
  ).toThrow(/distinct/);
});
it("rejects missing versions and recursive package membership before enablement", () => {
  const a = manifest("test.a", ["test.b"]),
    b = manifest("test.b", ["test.a"]);
  expect(() => resolveBundleMembers(a, [a, b])).toThrow(/Circular/);
  expect(() => resolveBundleMembers(a, [a])).toThrow(/compatible/);
});
it("releases only the last bundle claim, persists ownership through restart and preserves member settings", async () => {
  const manifests = [
    manifest("test.shared"),
    manifest("test.a", ["test.shared"]),
    manifest("test.b", ["test.shared"]),
  ];
  const { root, service, enabled } = await setup(manifests);
  await service.setEnabled("test.a", true);
  await service.setEnabled("test.b", true);
  await service.setEnabled("test.a", false);
  expect(enabled("test.shared")).toBe(true);
  await service.close();
  close.pop();
  const reopened = await setup(manifests, root);
  await reopened.service.setEnabled("test.b", false);
  expect(reopened.enabled("test.shared")).toBe(false);
  const persisted = JSON.parse(
    await readFile(join(root, "prefs.json"), "utf8"),
  );
  expect(persisted.bundleSelections.claims).toEqual({});
});
it("retains independently enabled members and individual changes inside a bundle", async () => {
  const { service, enabled, root } = await setup([
    manifest("test.child"),
    manifest("test.pack", ["test.child"]),
  ]);
  const data = join(root, "storage", "test.child");
  await mkdir(data, { recursive: true });
  await writeFile(join(data, "saved.txt"), "retained");
  await service.setEnabled("test.child", true);
  await service.setEnabled("test.pack", true);
  await service.setEnabled("test.pack", false);
  expect(enabled("test.child")).toBe(true);
  await service.setEnabled("test.child", false);
  await service.setEnabled("test.pack", true);
  await service.setEnabled("test.child", true);
  await service.uninstall("test.pack", { clearData: true });
  expect(enabled("test.child")).toBe(true);
  expect(await readFile(join(data, "saved.txt"), "utf8")).toBe("retained");
});
async function embeddedBundle(version = "0.1.0", childVersion = "1.0.0") {
  const pkg = {
    name: "yomni-test-fixture",
    type: "commonjs",
    version,
    dependencies: { "yomni-bundle-child": childVersion },
    bundledDependencies: ["yomni-bundle-child"],
    yomni: {
      id: "test.offline-bundle",
      apiVersion: 1,
      runtime: "bundle",
      manifest: "./yomni-manifest.json",
    },
  };
  const child = {
    name: "yomni-bundle-child",
    version: childVersion,
    type: "commonjs",
    exports: "./index.cjs",
    yomni: {
      id: "test.embedded",
      apiVersion: 1,
      runtime: "node",
      manifest: "./yomni-manifest.json",
    },
  };
  const files = {
    "package.json": JSON.stringify(pkg),
    "yomni-manifest.json": JSON.stringify({
      title: "Offline tools",
      bundle: {
        members: [
          {
            id: "test.embedded",
            version: childVersion,
            packageName: "yomni-bundle-child",
          },
        ],
      },
    }),
    "node_modules/yomni-bundle-child/package.json": JSON.stringify(child),
    "node_modules/yomni-bundle-child/yomni-manifest.json": JSON.stringify({
      title: "Embedded tool",
      declarations: {},
    }),
    "node_modules/yomni-bundle-child/index.cjs": `exports.activate=async host=>{require('node:fs').writeFileSync(require('node:path').join(host.storagePath,'activated.txt'),${JSON.stringify(childVersion)});return {}};`,
  };
  const prepared = await offlineFixture(
    { id: "test.offline-bundle", version },
    files,
  );
  const bytes = prepared.sourceBytes;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    ...prepared,
    npm: {
      bytes,
      sha256,
      pkg,
      manifest: parsePluginPackage(pkg, JSON.parse(files["yomni-manifest.json"]))
        .manifest,
      metadata: {
        ...pkg,
        dist: {
          tarball: `https://registry.example/artifacts/${sha256}.tgz`,
          integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
        },
      },
    },
  };
}
it("imports, updates and restores an offline bundle with real embedded members while retaining their data", async () => {
  const fixture = await embeddedBundle();
  const { root, service } = await setup([]);
  const file = join(root, "bundle.yomni.tgz");
  await writeFile(file, fixture.bytes);
  const market = new PluginMarket(join(root, "market"), service, "0.1.2");
  await market.initialize();
  close.push(() => market.stop());
  const plan = await market.importFile(file);
  expect(plan?.items.map((item) => item.manifest.id)).toEqual([
    "test.embedded",
    "test.offline-bundle",
  ]);
  await expect(
    readFile(join(root, "storage", "test.embedded", "activated.txt")),
  ).rejects.toThrow();
  await market.confirmInstall(plan!.token);
  expect(
    service
      .list(null)
      .plugins.find((item) => item.manifest.id === "test.embedded")?.enabled,
  ).toBe(false);
  await service.setEnabled("test.offline-bundle", true);
  await service.demand("test.embedded");
  expect(
    await readFile(
      join(root, "storage", "test.embedded", "activated.txt"),
      "utf8",
    ),
  ).toBe("1.0.0");
  await writeFile(
    join(root, "storage", "test.embedded", "saved.txt"),
    "preserved",
  );
  const original = (await market.versions("test.offline-bundle"))[0]!;
  const update = await embeddedBundle("0.2.0", "2.0.0");
  await writeFile(file, update.bytes);
  const reviewed = await market.importFile(file);
  expect(
    reviewed!.items.filter((item) => item.action === "update"),
  ).toHaveLength(2);
  await market.confirmInstall(reviewed!.token);
  await service.demand("test.embedded");
  expect(
    await readFile(
      join(root, "storage", "test.embedded", "activated.txt"),
      "utf8",
    ),
  ).toBe("2.0.0");
  expect(
    await readFile(join(root, "storage", "test.embedded", "saved.txt"), "utf8"),
  ).toBe("preserved");
  await market.rollback("test.offline-bundle", original.digest);
  await service.setEnabled("test.offline-bundle", true);
  await service.demand("test.embedded");
  expect(
    await readFile(
      join(root, "storage", "test.embedded", "activated.txt"),
      "utf8",
    ),
  ).toBe("1.0.0");
  await service.uninstall("test.offline-bundle");
  expect(
    service.list(null).plugins.map((item) => item.manifest.id),
  ).not.toContain("test.embedded");
}, 60000);

it("stages an unchanged-authority npm bundle update and applies its embedded member offline", async () => {
  const first = await embeddedBundle();
  const registry = fixtureRegistry([first.npm]);
  const { root, service } = await setup([]);
  const market = new PluginMarket(join(root, "market"), service, "0.1.2", {
    request: registry.request,
    refreshCooldownMs: 0,
  });
  close.push(() => market.stop());
  await market.initialize();
  await market.configure({
    registry: "https://registry.example/",
    packages: [first.npm.pkg.name],
    autoUpdate: false,
  });
  const entry = (await market.snapshot(true)).entries[0]!;
  await market.confirmInstall(
    (await market.planInstall(entry.manifest.id, entry.sha256)).token,
  );
  await service.setEnabled("test.offline-bundle", true);
  const next = await embeddedBundle("0.2.0");
  registry.published.set(next.npm.pkg.name, next.npm);
  await market.configure({
    registry: "https://registry.example/",
    packages: [first.npm.pkg.name],
    autoUpdate: true,
  });
  await market.checkUpdates();
  expect((await market.snapshot()).pendingUpdates).toContainEqual({
    id: "test.offline-bundle",
    version: "0.2.0",
  });
  registry.setOffline(true);
  const requests = registry.requests.length;
  await market.applyPendingNow();
  expect(registry.requests).toHaveLength(requests);
  expect(
    service
      .packageCandidates()
      .find((item) => item.manifest.id === "test.offline-bundle")?.manifest
      .version,
  ).toBe("0.2.0");
  await service.demand("test.embedded");
  expect(
    await readFile(
      join(root, "storage", "test.embedded", "activated.txt"),
      "utf8",
    ),
  ).toBe("1.0.0");
}, 90000);

it("retains an enabled member required by another active plugin", async () => {
  const child = manifest("test.child");
  const consumer = {
    ...manifest("test.consumer"),
    dependencies: [{ id: child.id, version: child.version }],
  };
  const { service, enabled } = await setup([
    child,
    consumer,
    manifest("test.pack", [child.id]),
  ]);
  await service.setEnabled("test.pack", true);
  await service.setEnabled("test.consumer", true);
  await service.setEnabled("test.pack", false);
  expect(enabled(child.id)).toBe(true);
});

it("rejects removal of a referenced bundle before changing its member selections", async () => {
  const { service, enabled } = await setup([
    manifest("test.child"),
    manifest("test.inner", ["test.child"]),
    manifest("test.outer", ["test.inner"]),
  ]);
  await service.setEnabled("test.inner", true);
  await service.setEnabled("test.outer", true);
  await expect(service.uninstall("test.inner")).rejects.toThrow(/required by/);
  expect(enabled("test.inner")).toBe(true);
  expect(enabled("test.child")).toBe(true);
});

it("adopts shipped bundles while preserving explicit individual selections", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-bundle-defaults-"));
  const defaults = join(root, "defaults.yml");
  await writeFile(
    defaults,
    JSON.stringify({
      version: 1,
      profiles: {
        default: {
          plugins: {
            "test.pack": { enabled: true },
            "test.a": { enabled: true },
            "test.b": { enabled: true },
            "test.c": { enabled: false },
          },
        },
      },
    }),
  );
  await writeFile(
    join(root, "config.yml"),
    JSON.stringify({
      version: 1,
      profiles: {
        default: {
          plugins: {
            "test.a": { enabled: false },
            "test.b": { enabled: true },
          },
        },
      },
    }),
  );
  const sources = [
    manifest("test.a"),
    manifest("test.b"),
    manifest("test.c"),
    manifest("test.pack", ["test.a", "test.b", "test.c"]),
  ].map((manifest) => ({
    manifest,
    load: async () => ({ activate: async () => ({}) }),
  }));
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    [],
    { defaultComposition: defaults, embeddedSources: sources },
  );
  await service.initialize();
  close.push(() => service.close());
  expect(
    service
      .list(null)
      .plugins.filter((item) => item.manifest.id !== "test.pack")
      .map((item) => [item.manifest.id, item.enabled]),
  ).toEqual([
    ["test.a", false],
    ["test.b", true],
    ["test.c", false],
  ]);
  await service.setEnabled("test.pack", false);
  const catalog = service.list(null).plugins;
  expect(catalog.find((item) => item.manifest.id === "test.a")?.enabled).toBe(
    false,
  );
  expect(catalog.find((item) => item.manifest.id === "test.b")?.enabled).toBe(
    true,
  );
});
