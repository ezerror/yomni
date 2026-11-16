import { afterEach, expect, it, vi } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse, stringify } from "yaml";
import { userScopeConfigurationPath } from "../src/main/plugins/plugin-config-store";
import { PluginService } from "../src/main/plugins/plugin-service";
import {
  readPluginManifest,
  writePluginPackage,
} from "./fixtures/plugin-package";

const CORE = "example.core";
const CONSUMER = "example.consumer";
const roots: string[] = [];
const services: PluginService[] = [];
afterEach(async () => {
  for (const service of services.splice(0).reverse()) await service.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

async function fixture({
  override = "invalid",
  bundled = true,
  consumer = false,
  clearLocalData,
}: {
  override?: "invalid" | "valid" | "none";
  bundled?: boolean;
  consumer?: boolean;
  clearLocalData?: (owner: string) => Promise<void>;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "yomni-uninstall-fallback-"));
  roots.push(root);
  const plugins = join(root, "plugins");
  const core = join(plugins, "core");
  const other = join(root, "external");
  const caller = join(plugins, "consumer");
  const prefs = join(root, "prefs.json");
  const globalComposition = join(root, "config.yml");
  const grants = join(root, "grants.json");
  const manifest = {
    id: CORE,
    name: "Shipped core",
    apiVersion: 1,
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    config: { note: { type: "string", title: "Note", default: "" } },
    declarations: {},
    provides: {
      [`${CORE}.value`]: { contract: "example.value", apiVersion: 1 },
    },
  };
  const implementation = (value: string) => `
    exports.activate = async host => {
      const { appendFileSync } = require('node:fs');
      const { join } = require('node:path');
      const instance = require('node:crypto').randomUUID();
      appendFileSync(join(host.storagePath, 'lifecycle.log'), 'start\\n');
      host.lifetime.defer(() => appendFileSync(join(host.storagePath, 'lifecycle.log'), 'stop\\n'));
      return { services: { '${CORE}.value': {
        contract: 'example.value', apiVersion: 1,
        methods: { read: { call: async () => ({ value: '${value}', instance }) } }
      } } };
    };
  `;
  if (bundled) {
    await writePluginPackage(core, manifest);
    await writeFile(join(core, "index.cjs"), implementation("bundled"));
  }
  const installed = [];
  if (override !== "none") {
    await writePluginPackage(other, {
      ...manifest,
      name: "External override",
      ...(override === "invalid" ? { activationScope: "scoped" } : {}),
    });
    await writeFile(join(other, "index.cjs"), implementation("external"));
    installed.push({
      id: CORE,
      directory: other,
      manifest: JSON.stringify(
        override === "valid" ? readPluginManifest(other) : manifest,
      ),
      kind: "plugin",
    });
  }
  if (consumer) {
    await writePluginPackage(caller, {
      id: CONSUMER,
      name: "Core consumer",
      apiVersion: 1,
      version: "1.0.0",
      main: "index.cjs",
      permissions: [],
      declarations: {},
      dependencies: [{ id: CORE, version: "1.0.0" }],
      consumes: {
        core: { contract: "example.value", apiVersion: 1, autoBind: true },
      },
    });
    await writeFile(
      join(caller, "index.cjs"),
      `exports.activate = async host => {
        const { appendFileSync } = require('node:fs');
        const { join } = require('node:path');
        appendFileSync(join(host.storagePath, 'lifecycle.log'), 'start\\n');
        host.lifetime.defer(() => appendFileSync(join(host.storagePath, 'lifecycle.log'), 'stop\\n'));
        return {};
      };`,
    );
  }
  await writeFile(prefs, JSON.stringify({ installed }));
  await writeFile(
    globalComposition,
    stringify({
      version: 1,
      profiles: {
        default: {
          plugins: {
            [CORE]: { enabled: true },
            ...(consumer ? { [CONSUMER]: { enabled: true } } : {}),
          },
        },
      },
    }),
  );
  const open = async () => {
    const service = new PluginService(prefs, join(root, "storage"), [], {
      ...(bundled ? { pluginDirectories: [plugins] } : {}),
      globalComposition,
      grantsFile: grants,
      ...(clearLocalData ? { clearLocalData } : {}),
      trustedBundled: {
        ...(bundled ? { [CORE]: core } : {}),
        ...(consumer ? { [CONSUMER]: caller } : {}),
      },
    });
    services.push(service);
    await service.initialize();
    return service;
  };
  return {
    root,
    core,
    other,
    prefs,
    grants,
    globalComposition,
    open,
    service: await open(),
  };
}

it("removes an invalid installed override while retaining its live shipped fallback across restart", async () => {
  const f = await fixture();
  expect(
    f.service.list().plugins.find((item) => item.manifest.id === CORE),
  ).toMatchObject({
    origin: "bundled",
    effectiveEnabled: true,
    removable: true,
  });
  expect(f.service.list().errors).toContainEqual(
    expect.objectContaining({ id: CORE }),
  );
  await f.service.uninstall(CORE);
  expect(JSON.parse(await readFile(f.prefs, "utf8"))).toMatchObject({
    installed: [],
  });
  expect(
    JSON.parse(await readFile(f.prefs, "utf8")).removedBundled ?? [],
  ).not.toContain(CORE);
  expect(f.service.list().errors).toEqual([]);
  expect(
    f.service.list().plugins.find((item) => item.manifest.id === CORE),
  ).toMatchObject({
    origin: "bundled",
    effectiveEnabled: true,
    removable: false,
  });
  expect((await stat(f.other)).isDirectory()).toBe(true);
  expect((await stat(f.core)).isDirectory()).toBe(true);
  await f.service.close();
  services.splice(services.indexOf(f.service), 1);
  const restarted = await f.open();
  expect(restarted.list().errors).toEqual([]);
  expect(
    restarted.list().plugins.find((item) => item.manifest.id === CORE),
  ).toMatchObject({
    origin: "bundled",
    effectiveEnabled: true,
  });
});

it("clears only the broken override when the fallback has live dependent service consumers", async () => {
  const f = await fixture({ consumer: true });
  await f.service.setEnabled(CORE, true);
  const configBefore = await readFile(f.globalComposition, "utf8");
  const grantsBefore = await readFile(f.grants, "utf8");
  const handle = f.service.serviceHandle(CONSUMER, "core");
  const before = await handle.call("read", {});
  expect(before).toMatchObject({ value: "bundled" });
  expect(f.service.dependents(CORE)).toContainEqual(
    expect.objectContaining({ id: CONSUMER }),
  );
  await f.service.uninstall(CORE);
  expect(await handle.call("read", {})).toEqual(before);
  expect(await readFile(f.globalComposition, "utf8")).toBe(configBefore);
  expect(await readFile(f.grants, "utf8")).toBe(grantsBefore);
  for (const id of [CORE, CONSUMER]) {
    expect(
      f.service.list().plugins.find((item) => item.manifest.id === id)
        ?.effectiveEnabled,
    ).toBe(true);
    expect(
      await readFile(join(f.root, "storage", id, "lifecycle.log"), "utf8"),
    ).toBe("start\n");
  }
  expect(f.service.list().errors).toEqual([]);
});

it("keeps the existing uninstall and disabled fallback behavior for a valid external override", async () => {
  const f = await fixture({ override: "valid" });
  await f.service.setEnabled(CORE, true);
  expect(
    f.service.list().plugins.find((item) => item.manifest.id === CORE),
  ).toMatchObject({
    origin: "installed",
    effectiveEnabled: true,
  });
  await f.service.uninstall(CORE);
  expect(JSON.parse(await readFile(f.prefs, "utf8")).installed).toEqual([]);
  expect(
    f.service.list().plugins.find((item) => item.manifest.id === CORE),
  ).toMatchObject({
    origin: "bundled",
    effectiveEnabled: false,
  });
  expect((await stat(f.other)).isDirectory()).toBe(true);
  await f.service.setEnabled(CORE, true);
  expect(
    f.service.list().plugins.find((item) => item.manifest.id === CORE)
      ?.effectiveEnabled,
  ).toBe(true);
});

it("removes a broken installed record without a fallback using normal cleanup", async () => {
  const f = await fixture({ bundled: false });
  expect(f.service.list().plugins).toEqual([]);
  expect(f.service.list().errors).toContainEqual(
    expect.objectContaining({ id: CORE }),
  );
  await f.service.uninstall(CORE);
  expect(JSON.parse(await readFile(f.prefs, "utf8")).installed).toEqual([]);
  expect(f.service.list().errors).toEqual([]);
  expect((await stat(f.other)).isDirectory()).toBe(true);
});

it("still protects a pure shipped core when there is no installed override to remove", async () => {
  const f = await fixture({ override: "none" });
  expect(
    f.service.list().plugins.find((item) => item.manifest.id === CORE)
      ?.removable,
  ).toBe(false);
  await expect(f.service.uninstall(CORE)).rejects.toThrow(
    "Core plugins cannot be uninstalled",
  );
  expect(
    f.service.list().plugins.find((item) => item.manifest.id === CORE)
      ?.effectiveEnabled,
  ).toBe(true);
});

async function seedData(f: Awaited<ReturnType<typeof fixture>>) {
  const storage = join(f.root, "storage", CORE);
  const neighbor = join(f.root, "storage", "another.plugin");
  for (const path of [storage, neighbor]) {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "data.json"), "retained data");
  }
  const scopes = [
    f.globalComposition,
    userScopeConfigurationPath(f.globalComposition, "unopened-project"),
    userScopeConfigurationPath(
      f.globalComposition,
      "independent",
      "unopened-chat",
    ),
  ];
  for (const path of scopes) {
    await mkdir(join(path, ".."), { recursive: true });
    const document = await readFile(path, "utf8").then(parse, () => ({
      version: 1,
    }));
    document.profiles ??= {};
    document.profiles.default ??= {};
    document.profiles.default.plugins ??= {};
    for (const id of [CORE, "another.plugin"]) {
      document.profiles.default.plugins[id] ??= {};
      document.profiles.default.plugins[id].config = { note: id };
    }
    await writeFile(path, stringify(document));
  }
  return { storage, neighbor, scopes };
}

it("preserves settings and data by default for a local directory install", async () => {
  const clear = vi.fn(async () => {});
  const f = await fixture({
    override: "valid",
    bundled: false,
    clearLocalData: clear,
  });
  const data = await seedData(f);
  await f.service.uninstall(CORE);
  expect(await readFile(join(data.storage, "data.json"), "utf8")).toBe(
    "retained data",
  );
  for (const path of data.scopes)
    expect(
      parse(await readFile(path, "utf8")).profiles.default.plugins[CORE].config,
    ).toEqual({ note: CORE });
  expect(clear).not.toHaveBeenCalled();
  await f.service.importDirectory(f.other);
  expect(
    parse(await readFile(f.globalComposition, "utf8")).profiles.default.plugins[
      CORE
    ].config,
  ).toEqual({ note: CORE });
});

it("clears only the selected owner's data after its lifetime ends, including unopened settings", async () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  const clear = vi.fn(async () => {
    expect(
      await readFile(join(f.root, "storage", CORE, "lifecycle.log"), "utf8"),
    ).toBe("start\nstop\n");
  });
  f = await fixture({
    override: "valid",
    bundled: false,
    clearLocalData: clear,
  });
  const data = await seedData(f);
  await f.service.setEnabled(CORE, true);
  await f.service["runtime"].demand(CORE);
  await f.service.uninstall(CORE, { clearData: true });
  expect(clear).toHaveBeenCalledExactlyOnceWith(CORE);
  await expect(stat(data.storage)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(data.neighbor, "data.json"), "utf8")).toBe(
    "retained data",
  );
  for (const path of data.scopes) {
    const plugins = parse(await readFile(path, "utf8")).profiles.default
      .plugins;
    expect(plugins[CORE].config).toBeUndefined();
    expect(plugins["another.plugin"].config).toEqual({
      note: "another.plugin",
    });
  }
  expect((await stat(f.other)).isDirectory()).toBe(true);
  await f.service.importDirectory(f.other);
  await f.service.setEnabled(CORE, true);
  await expect(stat(join(data.storage, "data.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("requires an active shipped fallback to be disabled before deleting its shared data", async () => {
  const clear = vi.fn(async () => {});
  const f = await fixture({ clearLocalData: clear });
  const data = await seedData(f);
  await expect(
    f.service.uninstall(CORE, { clearData: true }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(clear).not.toHaveBeenCalled();
  expect(JSON.parse(await readFile(f.prefs, "utf8")).installed).toHaveLength(1);
  await f.service.setEnabled(CORE, false);
  await f.service.uninstall(CORE, { clearData: true });
  expect(clear).toHaveBeenCalledExactlyOnceWith(CORE);
  await expect(stat(data.storage)).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    f.service.list().plugins.find((item) => item.manifest.id === CORE),
  ).toMatchObject({ origin: "bundled", effectiveEnabled: false });
});

it("also deletes managed data for a broken install without executing its code", async () => {
  const f = await fixture({ bundled: false });
  const data = await seedData(f);
  await f.service.uninstall(CORE, { clearData: true });
  await expect(stat(data.storage)).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.service.list().errors).toEqual([]);
  expect((await stat(f.other)).isDirectory()).toBe(true);
});

it("remembers opted-in data cleanup and retries it on restart before reinstallation", async () => {
  const clear = vi
    .fn(async () => {})
    .mockRejectedValueOnce(new Error("cleanup unavailable"));
  const f = await fixture({
    override: "valid",
    bundled: false,
    clearLocalData: clear,
  });
  const data = await seedData(f);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(
      f.service.uninstall(CORE, { clearData: true }),
    ).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(
      JSON.parse(await readFile(f.prefs, "utf8")).pendingDataCleanup,
    ).toEqual([CORE]);
    await f.service.close();
    services.splice(services.indexOf(f.service), 1);
    const reopened = await f.open();
    await expect(stat(data.storage)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      JSON.parse(await readFile(f.prefs, "utf8")).pendingDataCleanup,
    ).toEqual([]);
    await reopened.importDirectory(f.other);
  } finally {
    logged.mockRestore();
  }
});
