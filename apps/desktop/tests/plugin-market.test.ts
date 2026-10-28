import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  rm,
  readFile,
  writeFile,
  readdir,
  stat,
} from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { x } from "tar";
import { ToolRegistry } from "@anypal/agent-host";
import { parsePluginManifest } from "@anypal/plugin-host";
import { PluginService } from "../src/main/plugins/plugin-service";
import { GrantLedger } from "../src/main/plugins/grant-ledger";
import {
  PluginMarket,
  compareVersions,
  marketSourceSchema,
} from "../src/main/plugins/plugin-market";
import { NpmPluginCatalog } from "../src/main/plugins/packages/npm-catalog";
import { fixtureRegistry, npmFixture } from "./fixtures/npm-market";
import { offlineFixture } from "./fixtures/offline-package.mjs";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0).reverse()) await fn();
  delete (globalThis as any).__palFixtureActivated;
});
async function setup(initial = [npmFixture()]) {
  const root = await mkdtemp(join(tmpdir(), "pal-npm-market-"));
  cleanup.push(async () => {
    const checked = relative(tmpdir(), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe cleanup");
    await rm(root, { recursive: true, force: true });
  });
  const registry = fixtureRegistry(initial);
  const plugins = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    new ToolRegistry(),
  );
  await plugins.initialize();
  cleanup.push(() => plugins.close());
  const market = new PluginMarket(join(root, "market"), plugins, "0.1.2", {
    request: registry.request,
    refreshCooldownMs: 0,
  });
  cleanup.push(async () => market.stop());
  await market.initialize();
  await market.configure({
    registry: "https://registry.example/",
    packages: initial.map((item) => item.pkg.name),
    autoUpdate: false,
  });
  const select = async (id = initial[0]!.manifest.id) => {
    const entry = (await market.snapshot(true)).entries.find(
      (value) => value.manifest.id === id,
    )!;
    return market.planInstall(id, entry.sha256);
  };
  return { root, plugins, market, registry, select };
}

it("installs an active plugin's changed host renderer declaration stopped until a fresh enable review", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  await f.plugins.setEnabled("example.market", null, true);
  expect(f.plugins.list("").plugins[0]?.state).toBe("active");
  const next = await offlineFixture(
    {
      id: "example.market",
      version: "2.0.0",
      hostRenderers: { main: { root: "ui", entry: "main.js" } },
    },
    {
      "dist/index.cjs": "exports.activate=async()=>({});",
      "ui/main.js": "export default function Fixture(){return null}",
    },
  );
  const archive = join(f.root, "changed-renderer.pal.tgz");
  await writeFile(archive, next.bytes);
  await expect(f.market.importFile(archive)).resolves.toBeUndefined();
  expect(f.plugins.list("").plugins[0]).toMatchObject({
    manifest: { version: "2.0.0" },
    granted: false,
    state: "inactive",
  });
}, 90_000);

it("rejects retired source configuration and npm selector aliases", () => {
  const manifest = npmFixture().manifest;
  expect(parsePluginManifest(manifest)).toEqual(manifest);
  expect(() =>
    marketSourceSchema.parse({ mode: "github", repositories: [] }),
  ).toThrow();
  expect(() =>
    marketSourceSchema.parse({
      registry: "https://token@registry.example/",
      packages: [],
    }),
  ).toThrow();
  expect(() =>
    marketSourceSchema.parse({
      registry: "https://registry.example/",
      packages: ["example@^1.0.0"],
    }),
  ).toThrow();
});

it("retains reviewed/installed generations and removes unreferenced installs without touching user data", async () => {
  const f = await setup();
  const plan = await f.select();
  const cache = join(f.root, "market/installations");
  const reviewed = (await readdir(cache)).filter((name) =>
    /^[a-f0-9]{64}$/.test(name),
  );
  const orphan = join(cache, "0".repeat(64));
  await mkdir(orphan);
  const storage = join(f.root, "storage/keep.txt");
  await mkdir(join(f.root, "storage"), { recursive: true });
  await writeFile(storage, "user data");
  await f.market.pruneCache();
  await expect(stat(orphan)).rejects.toMatchObject({ code: "ENOENT" });
  for (const generation of reviewed)
    expect((await stat(join(cache, generation))).isDirectory()).toBe(true);
  await f.market.confirmInstall(plan.token);
  await f.market.pruneCache();
  for (const generation of reviewed)
    expect((await stat(join(cache, generation))).isDirectory()).toBe(true);
  await f.plugins.uninstall("example.market");
  await f.market.forgetPackage("example.market");
  for (const generation of reviewed)
    await expect(stat(join(cache, generation))).rejects.toMatchObject({
      code: "ENOENT",
    });
  expect(await readFile(storage, "utf8")).toBe("user data");
  expect(await f.market.versions("example.market")).toEqual([]);
}, 30_000);

it("rejects a legacy pending array without rewriting stored data", async () => {
  const f = await setup();
  const file = join(f.root, "market/pending.json");
  await writeFile(file, "[]\n");
  const snapshot = await f.market.snapshot();
  expect(snapshot.error).toContain("Invalid pending installation record");
  expect(snapshot.pendingUpdates).toEqual([]);
  expect(await readFile(file, "utf8")).toBe("[]\n");
});

it("rejects a retired GitHub source without migrating stored data", async () => {
  const f = await setup();
  const root = join(f.root, "legacy-market");
  await mkdir(root, { recursive: true });
  const file = join(root, "source.json");
  await writeFile(
    file,
    JSON.stringify({
      mode: "github",
      repositories: ["example/retired-todo"],
      autoUpdate: true,
    }),
  );
  const market = new PluginMarket(root, f.plugins, "0.1.2", {
    request: f.registry.request,
  });
  cleanup.push(async () => market.stop());
  await market.initialize();
  const snapshot = await market.snapshot();
  expect(snapshot.error).toContain("Invalid plugin source settings");
  expect(snapshot.source.autoUpdate).toBe(false);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
    mode: "github",
    repositories: ["example/retired-todo"],
    autoUpdate: true,
  });
});

it("discards only the cancelled plan and keeps catalog bytes available for another review", async () => {
  const f = await setup();
  const first = await f.select(),
    second = await f.select();
  await f.market.discardInstallPlan(first.token);
  await expect(f.market.confirmInstall(first.token)).rejects.toThrow("expired");
  await f.market.confirmInstall(second.token);
  const next = await f.select();
  await f.market.discardInstallPlan(next.token);
  expect(f.plugins.packageCandidates()).toHaveLength(1);
}, 30_000);

it("reviews exact dependency builds and runs them only after installation confirmation", async () => {
  const item = npmFixture(
    "example.build",
    {},
    {
      postinstall:
        "node -e \"require('node:fs').writeFileSync('BUILD_COMPLETED','ok')\"",
    },
  );
  const { root, market, select } = await setup([item]);
  const plan = await select();
  expect(plan.dependencyBuilds).toEqual([
    {
      pluginId: item.manifest.id,
      packages: [`${item.pkg.name}@${item.pkg.version}`],
    },
  ]);
  expect((globalThis as any).__palFixtureActivated).toBeUndefined();
  await market.confirmInstall(plan.token);
  const prefs = JSON.parse(await readFile(join(root, "prefs.json"), "utf8"));
  expect(
    await readFile(
      join(prefs.installed[0].directory, "BUILD_COMPLETED"),
      "utf8",
    ),
  ).toBe("ok");
}, 30_000);
it("reviews local npm builds through the same plan and retains the selected bytes", async () => {
  const item = npmFixture(
    "example.local-build",
    {},
    {
      postinstall:
        "node -e \"require('node:fs').writeFileSync('BUILD_COMPLETED','local')\"",
    },
  );
  const f = await setup([]);
  const file = join(f.root, "selected.tgz");
  await writeFile(file, item.bytes);
  const plan = await f.market.importFile(file);
  expect(plan?.dependencyBuilds?.[0]?.packages).toEqual([
    `${item.pkg.name}@${item.pkg.version}`,
  ]);
  expect(f.plugins.packageCandidates()).toEqual([]);
  // Confirmation installs the copied, reviewed bytes, not a mutable picker path.
  await writeFile(file, "changed after review");
  await f.market.confirmInstall(plan!.token);
  const prefs = JSON.parse(await readFile(join(f.root, "prefs.json"), "utf8"));
  expect(
    await readFile(
      join(prefs.installed[0].directory, "BUILD_COMPLETED"),
      "utf8",
    ),
  ).toBe("local");
  expect(f.plugins.list("").plugins[0]?.package?.source).toBe("local");
}, 30_000);
it("reports local package preparation immediately and cancels before installation", async () => {
  const item = npmFixture("example.cancel-import");
  const f = await setup([]);
  const file = join(f.root, "selected.tgz");
  await writeFile(file, item.bytes);
  const importing = f.market.importFile(file);
  expect(f.market.packagePreparation()).toEqual({ phase: "checking" });
  f.market.cancelPackagePreparation();
  expect(f.market.packagePreparation()).toEqual({ phase: "cancelling" });
  await expect(importing).rejects.toThrow();
  expect(f.market.packagePreparation()).toBeNull();
  expect(f.plugins.packageCandidates()).toEqual([]);
}, 30_000);
it("keeps locally imported packages out of the registry catalog", async () => {
  const item = npmFixture("example.local-only");
  const f = await setup([]);
  const file = join(f.root, "selected.tgz");
  await writeFile(file, item.bytes);
  const plan = await f.market.importFile(file);
  await f.market.confirmInstall(plan!.token);
  expect(f.plugins.packageCandidates()[0]?.source).toBe("local");
  const requests = f.registry.requests.length;
  const snapshot = await f.market.snapshot(true);
  expect(snapshot.entries).toEqual([]);
  expect(snapshot.error).toBeUndefined();
  expect(f.registry.requests.length).toBe(requests);
}, 30_000);
it("explains when a package conflicts with an existing folder installation", async () => {
  const item = npmFixture("example.directory");
  const f = await setup([]);
  const archive = join(f.root, "selected.tgz");
  const directory = join(f.root, "directory");
  await writeFile(archive, item.bytes);
  await mkdir(directory);
  await x({ file: archive, cwd: directory, strip: 1 });
  await f.plugins.importDirectory(directory);

  await expect(f.market.importFile(archive)).rejects.toMatchObject({
    code: "CONFLICT",
    source: "plugin-install-directory",
  });
}, 30_000);
it.each([
  ["1.0.0-beta.2", "1.0.0-beta.10", -1],
  ["1.0.0-beta", "1.0.0", -1],
  ["1.0.0+one", "1.0.0+two", 0],
  ["2.0.0", "1.9.9", 1],
] as const)("orders release %s and %s", (a, b, sign) =>
  expect(Math.sign(compareVersions(a, b))).toBe(sign),
);
it("discovers standard npm tarballs without activation and rejects a substituted cached archive", async () => {
  const f = await setup();
  const snapshot = await f.market.snapshot(true);
  expect(snapshot.entries).toHaveLength(1);
  expect((globalThis as any).__palFixtureActivated).toBeUndefined();
  const entry = snapshot.entries[0]!;
  const catalog = new NpmPluginCatalog(
    join(f.root, "market"),
    f.registry.request,
  );
  await writeFile(await catalog.archive(entry.sha256), "changed");
  await expect(catalog.archive(entry.sha256)).rejects.toThrow("integrity");
});
it("installs reviewed npm bytes inertly through real pnpm, then explicitly enables", async () => {
  const f = await setup();
  const plan = await f.select();
  await f.market.confirmInstall(plan.token);
  expect((globalThis as any).__palFixtureActivated).toBeUndefined();
  expect(f.plugins.list("").plugins[0]).toMatchObject({
    granted: true,
    state: "inactive",
    package: { source: "npm" },
  });
  await f.plugins.setEnabled("example.market", null, true);
  expect(f.plugins.list("").plugins[0]?.state).toBe("active");
  await expect(f.market.confirmInstall(plan.token)).rejects.toThrow("expired");
}, 60_000);
it("rejects authority changes after review", async () => {
  const f = await setup();
  const first = await f.select();
  await f.market.configure({
    registry: "https://other.example/",
    packages: [],
  });
  await expect(f.market.confirmInstall(first.token)).rejects.toThrow("expired");
  expect(f.plugins.list("").plugins).toEqual([]);
});
it("keeps the selected installation after a failed update and rolls back a stopped update", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  const original = f.plugins.packageCandidates()[0]!;
  const next = npmFixture("example.market", { version: "2.0.0" });
  f.registry.published.set(next.pkg.name, next);
  await f.market.confirmInstall((await f.select()).token);
  expect(f.plugins.packageCandidates()[0]?.manifest.version).toBe("2.0.0");
  await f.market.rollback("example.market", original.digest!);
  expect(f.plugins.packageCandidates()[0]?.manifest.version).toBe("1.0.0");
  const before = await readFile(join(f.root, "prefs.json"), "utf8");
  const blocked = npmFixture(
    "example.market",
    { version: "3.0.0" },
    { postinstall: 'node -e "process.exit(99)"' },
  );
  f.registry.published.set(blocked.pkg.name, blocked);
  await expect(
    f.market.confirmInstall((await f.select()).token),
  ).rejects.toThrow();
  expect(await readFile(join(f.root, "prefs.json"), "utf8")).toBe(before);
}, 120_000);
it("replaces an active plugin immediately and restores its enabled state", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  await f.plugins.setEnabled("example.market", null, true);
  const previous = f.plugins.packageCandidates()[0]!;
  const next = npmFixture("example.market", { version: "2.0.0" });
  f.registry.published.set(next.pkg.name, next);
  const plan = await f.select();
  expect(plan.restartRequired).toBe(false);
  await f.market.confirmInstall(plan.token);
  expect(f.plugins.packageCandidates()[0]?.manifest.version).toBe("2.0.0");
  expect(f.plugins.list("").plugins[0]?.state).toBe("active");
  expect((await f.market.snapshot()).pendingUpdates).toEqual([]);
  await f.market.rollback("example.market", previous.digest!);
  expect(f.plugins.packageCandidates()[0]?.manifest.version).toBe("1.0.0");
  expect(f.plugins.list("").plugins[0]?.state).toBe("active");
}, 90_000);
it("restores the running version if an active update fails after teardown", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  await f.plugins.setEnabled("example.market", null, true);
  const next = npmFixture("example.market", { version: "2.0.0" });
  f.registry.published.set(next.pkg.name, next);
  const original = GrantLedger.prototype.grant;
  vi.spyOn(GrantLedger.prototype, "grant").mockImplementation(async function (
    this: GrantLedger,
    id,
    manifest,
  ) {
    if (manifest.version === "2.0.0") throw new Error("fixture grant failure");
    return original.call(this, id, manifest);
  });
  await expect(
    f.market.confirmInstall((await f.select()).token),
  ).rejects.toThrow();
  expect(f.plugins.packageCandidates()[0]?.manifest.version).toBe("1.0.0");
  expect(f.plugins.list("").plugins[0]?.state).toBe("active");
}, 90_000);
it("restarts active dependency consumers after a grouped update", async () => {
  const firstDependency = npmFixture("example.dep");
  const firstRoot = npmFixture("example.root", {
    dependencies: [{ id: "example.dep", version: "1.0.0" }],
  });
  const f = await setup([firstRoot, firstDependency]);
  await f.market.confirmInstall((await f.select("example.root")).token);
  await f.plugins.setEnabled("example.root", null, true);
  const nextDependency = npmFixture("example.dep", { version: "2.0.0" });
  const nextRoot = npmFixture("example.root", {
    version: "2.0.0",
    dependencies: [{ id: "example.dep", version: "2.0.0" }],
  });
  f.registry.published.set(nextDependency.pkg.name, nextDependency);
  f.registry.published.set(nextRoot.pkg.name, nextRoot);
  await f.market.confirmInstall((await f.select("example.root")).token);
  const active = f.plugins
    .list("")
    .plugins.filter((item) =>
      ["example.root", "example.dep"].includes(item.manifest.id),
    );
  expect(active).toHaveLength(2);
  expect(
    active.every(
      (item) => item.manifest.version === "2.0.0" && item.state === "active",
    ),
  ).toBe(true);
}, 90_000);
it("applies prepared automatic updates immediately while offline", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  await f.plugins.setEnabled("example.market", null, true);
  await f.market.configure({
    registry: "https://registry.example/",
    packages: [npmFixture().pkg.name],
    autoUpdate: true,
  });
  const next = npmFixture("example.market", { version: "2.0.0" });
  f.registry.published.set(next.pkg.name, next);
  await f.market.checkUpdates();
  expect((await f.market.snapshot()).pendingUpdates).toEqual([
    { id: "example.market", version: "2.0.0" },
  ]);
  f.registry.setOffline(true);
  const requests = f.registry.requests.length;
  await f.market.applyPendingNow();
  expect(f.registry.requests.length).toBe(requests);
  expect(f.plugins.packageCandidates()[0]?.manifest.version).toBe("2.0.0");
  expect(f.plugins.list("").plugins[0]?.state).toBe("active");
  expect((await f.market.snapshot()).pendingUpdates).toEqual([]);
}, 90_000);
it("reviews a dependency group once and rejects partial installation when a member needs blocked scripts", async () => {
  const dep = npmFixture("example.dep");
  const root = npmFixture("example.root", {
    dependencies: [{ id: dep.manifest.id, version: "1.0.0" }],
  });
  const f = await setup([root, dep]);
  const plan = await f.select();
  expect(plan.items.map((item) => item.manifest.id)).toEqual([
    "example.dep",
    "example.root",
  ]);
  await f.market.confirmInstall(plan.token);
  expect(
    f.plugins
      .list("")
      .plugins.every((item) => item.granted && item.state === "inactive"),
  ).toBe(true);
  await expect(f.plugins.uninstall(dep.manifest.id)).rejects.toThrow(
    "required by",
  );
  const broken = npmFixture(
    "example.broken",
    {},
    { install: 'node -e "process.exit(99)"' },
  );
  const group = npmFixture("example.group", {
    dependencies: [
      { id: broken.manifest.id, version: "1.0.0" },
      { id: "example.new", version: "1.0.0" },
    ],
  });
  const second = await setup([group, npmFixture("example.new"), broken]);
  await expect(
    second.market.confirmInstall((await second.select()).token),
  ).rejects.toThrow();
  expect(second.plugins.list("").plugins).toEqual([]);
}, 120_000);
it("rolls back an earlier batch member and its grant when persistence fails", async () => {
  const dep = npmFixture("example.dep");
  const root = npmFixture("example.root", {
    dependencies: [{ id: dep.manifest.id, version: "1.0.0" }],
  });
  const f = await setup([root, dep]);
  const plan = await f.select();
  const original = GrantLedger.prototype.grant;
  vi.spyOn(GrantLedger.prototype, "grant").mockImplementation(async function (
    this: GrantLedger,
    id,
    manifest,
  ) {
    if (id === root.manifest.id) throw new Error("fixture grant failure");
    return original.call(this, id, manifest);
  });
  await expect(f.market.confirmInstall(plan.token)).rejects.toThrow();
  expect(f.plugins.list("").plugins).toEqual([]);
  const ledger = new GrantLedger(join(f.root, "prefs.json.grants.json"));
  await ledger.initialize();
  expect(ledger.isGranted(dep.manifest.id, dep.manifest)).toBe(false);
}, 90_000);
it("rejects changed queued declarations while retaining the running version", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  await f.plugins.setEnabled("example.market", null, true);
  const next = npmFixture("example.market", { version: "2.0.0" });
  f.registry.published.set(next.pkg.name, next);
  await f.market.configure({
    registry: "https://registry.example/",
    packages: [npmFixture().pkg.name],
    autoUpdate: true,
  });
  await f.market.checkUpdates();
  const pending = JSON.parse(
    await readFile(join(f.root, "market/pending.json"), "utf8"),
  );
  await writeFile(
    join(pending.batches[0].prepared[0].folder, "pal-manifest.json"),
    JSON.stringify({
      ...JSON.parse(
        await readFile(
          join(pending.batches[0].prepared[0].folder, "pal-manifest.json"),
          "utf8",
        ),
      ),
      permissions: ["pal.fs.write"],
    }),
  );
  await expect(f.market.applyPendingNow()).rejects.toThrow();
  expect(f.plugins.packageCandidates()[0]?.manifest.version).toBe("1.0.0");
  expect(f.plugins.list("").plugins[0]?.state).toBe("active");
  expect((await f.market.snapshot()).pendingUpdates).toHaveLength(1);
}, 90_000);
it("does not automatically grant a permission increase", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  await f.market.configure({
    registry: "https://registry.example/",
    packages: [npmFixture().pkg.name],
    autoUpdate: true,
  });
  const next = npmFixture("example.market", {
    version: "2.0.0",
    permissions: ["pal.storage.read"],
  });
  f.registry.published.set(next.pkg.name, next);
  await f.market.checkUpdates();
  expect((await f.market.snapshot()).pendingUpdates).toEqual([]);
  expect(f.plugins.packageCandidates()[0]?.manifest.version).toBe("1.0.0");
}, 60_000);
