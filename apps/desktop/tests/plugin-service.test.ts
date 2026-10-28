import { writePluginPackage } from "./fixtures/plugin-package";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "@anypal/agent-host";
import { PluginService } from "../src/main/plugins/plugin-service";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function setup(
  activationScope?: "global" | "scoped",
  development = false,
  separateProfile = false,
) {
  const root = await mkdtemp(join(tmpdir(), "pal-plugin-test-"));
  roots.push(root);
  const directory = join(root, "plugin");
  await mkdir(directory);
  const manifest = {
    declarations: {},
    apiVersion: 1,
    id: "example.local",
    name: "Local",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    tools: [
      {
        id: "local_echo",
        title: "Echo",
        description: "Echo",
        inputSchema: { type: "object" },
        requiredPermissions: [],
      },
    ],
    ...(activationScope ? { activationScope } : {}),
  };
  await writePluginPackage(directory, manifest);
  await writeFile(
    join(directory, "index.cjs"),
    "exports.activate = async () => ({tools: [{definition: {id:'local_echo',title:'Echo',description:'Echo',inputSchema:{type:'object'},requiredPermissions:[]}, execute:async x=>x}]});",
  );
  // Two projects, so a project layer has somewhere to live.
  const projects = ["one", "two"].map((id) => ({ id, path: join(root, id) }));
  for (const project of projects)
    await mkdir(project.path, { recursive: true });
  const registry = new ToolRegistry();
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    registry,
    [],
    {
      projects: () => projects,
      development,
      ...(separateProfile ? { profileRoot: join(root, "profile") } : {}),
    },
  );
  await service.initialize();
  return { root, directory, manifest, service, registry, projects };
}
describe("local plugin service", () => {
  it("provides the selected profile root independently of plugin-owned storage", async () => {
    const { root, directory, service } = await setup(undefined, false, true);
    await writeFile(
      join(directory, "index.cjs"),
      `exports.activate = async host => {
        require("node:fs").writeFileSync(require("node:path").join(host.storagePath, "profile.json"), JSON.stringify(host.userDataPath));
        return {};
      };`,
    );
    try {
      await service.importDirectory(directory);
      await service.setEnabled("example.local", null, true);
      expect(
        JSON.parse(
          await readFile(
            join(root, "storage", "example.local", "profile.json"),
            "utf8",
          ),
        ),
      ).toBe(join(root, "profile"));
    } finally {
      await service.close();
    }
  });
  it("reads prepared scopes without disk refresh and reflects host enablement changes", async () => {
    const { service, directory, manifest } = await setup("scoped");
    try {
      await service.importDirectory(directory);
      await service.setEnabled(manifest.id, null, true);
      await service.setEnabled(manifest.id, "two", false);
      const fresh = vi.spyOn(service, "listFresh");
      const disk = vi.spyOn(service.config, "refresh");
      const values = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          service.readCatalog(i % 2 ? "two" : "one"),
        ),
      );
      expect(fresh).not.toHaveBeenCalled();
      expect(disk).not.toHaveBeenCalled();
      expect(values.map((v) => v.plugins[0]?.effectiveEnabled)).toEqual(
        Array.from({ length: 12 }, (_, i) => i % 2 === 0),
      );
      await service.setEnabled(manifest.id, null, false);
      expect(
        (await service.readCatalog("one")).plugins[0]?.effectiveEnabled,
      ).toBe(false);
      await service.setEnabled(manifest.id, null, true);
      expect(
        (await service.readCatalog("one")).plugins[0]?.effectiveEnabled,
      ).toBe(true);
    } finally {
      await service.close();
    }
  });

  it("admits new project and independent scopes once, and preserves explicit disk rescans", async () => {
    const { service, directory, manifest, root, projects } =
      await setup("scoped");
    try {
      await service.importDirectory(directory);
      await service.setEnabled(manifest.id, null, true);
      projects.push({ id: "three", path: join(root, "three") });
      const fresh = vi.spyOn(service, "listFresh");
      expect(
        (await service.readCatalog("three")).plugins[0]?.effectiveEnabled,
      ).toBe(true);
      await service.readCatalog("three");
      await service.readCatalog("independent", "new-session");
      await service.readCatalog("independent", "new-session");
      expect(fresh).toHaveBeenCalledTimes(2);
      await writeFile(
        join(root, "config.yml"),
        "version: 1\nprofiles:\n  default:\n    plugins:\n      example.local: { enabled: false }\n",
      );
      // Ordinary reads are prepared snapshots; explicitly inspecting settings
      // and the next model preparation still observe external edits.
      expect(
        (await service.readCatalog("one")).plugins[0]?.effectiveEnabled,
      ).toBe(true);
      expect(
        (await service.readCatalog("one", undefined, true)).plugins[0]
          ?.effectiveEnabled,
      ).toBe(false);
    } finally {
      await service.close();
    }
  });

  it("coalesces catalog read bursts without delaying prompt preparation behind every reader", async () => {
    const { service, directory, manifest } = await setup("scoped");
    try {
      await service.importDirectory(directory);
      await service.setEnabled(manifest.id, null, true);
      await service.setEnabled(manifest.id, "two", false);
      const refresh = service.config.refresh.bind(service.config);
      let release!: () => void;
      let entered!: () => void;
      const started = new Promise<void>((resolve) => (entered = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      let first = true;
      const spy = vi
        .spyOn(service.config, "refresh")
        .mockImplementation(async (...args) => {
          if (first) {
            first = false;
            entered();
            await gate;
          }
          return refresh(...args);
        });
      const readers = Array.from({ length: 12 }, (_, index) =>
        service.listFresh(index % 2 ? "two" : "one"),
      );
      await started;
      const preparation = service.collectPromptSections({
        projectId: "one",
        sessionId: "session",
        runId: "run",
        signal: new AbortController().signal,
      });
      release();
      const results = await Promise.all(readers);
      await preparation;
      // One catalog refresh and one prompt preparation, each resolving the
      // global scope. Previously all twelve readers queued their own refresh.
      expect(spy.mock.calls.filter(([scope]) => scope === null)).toHaveLength(
        2,
      );
      for (const [index, result] of results.entries())
        expect(
          result.plugins.find((p) => p.manifest.id === manifest.id)
            ?.effectiveEnabled,
        ).toBe(index % 2 === 0);
      spy.mockRestore();
      // No time-based cache: the next read sees a subsequent permission change.
      await service.setEnabled(manifest.id, null, false);
      expect(
        (await service.listFresh("one")).plugins[0]?.effectiveEnabled,
      ).toBe(false);
    } finally {
      await service.close();
    }
  });

  it("releases a failed catalog refresh so subsequent readers can retry", async () => {
    const { service } = await setup();
    try {
      const spy = vi
        .spyOn(service.config, "refresh")
        .mockRejectedValueOnce(new Error("read failed"));
      const results = await Promise.allSettled([
        service.listFresh("one"),
        service.listFresh("two"),
      ]);
      expect(results.map((result) => result.status)).toEqual([
        "rejected",
        "rejected",
      ]);
      await expect(service.listFresh("one")).resolves.toBeDefined();
      spy.mockRestore();
    } finally {
      await service.close();
    }
  });

  it("removes a registered plugin after its source ID changes", async () => {
    const { root, directory, manifest, service, projects } = await setup();
    await service.importDirectory(directory);
    await service.close();
    await writePluginPackage(directory, { ...manifest, id: "example.renamed" });
    const reopened = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
      [],
      { projects: () => projects },
    );
    try {
      await reopened.initialize();
      expect(reopened.list("one").errors).toEqual([
        expect.objectContaining({ id: "example.local" }),
      ]);
      await reopened.uninstall("example.local");
      expect(reopened.list("one").errors).toEqual([]);
      const prefs = JSON.parse(
        await readFile(join(root, "prefs.json"), "utf8"),
      );
      expect(prefs.installed).toEqual([]);
      expect(await stat(join(directory, "package.json"))).toBeDefined();
    } finally {
      await reopened.close();
    }
  });
  it("re-imports a changed local plugin ID from its recorded directory", async () => {
    const { root, directory, manifest, service, projects } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", null, true);
    await service.close();
    await writePluginPackage(directory, { ...manifest, id: "example.renamed" });
    const reopened = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
      [],
      { projects: () => projects },
    );
    try {
      await reopened.initialize();
      expect(await reopened.reimportChangedId("example.local")).toBe(
        "example.renamed",
      );
      const snapshot = reopened.list("one");
      expect(snapshot.errors).toEqual([]);
      expect(snapshot.plugins.map((item) => item.manifest.id)).toEqual([
        "example.renamed",
      ]);
      expect(snapshot.plugins[0]?.globalEnabled).toBe(false);
      expect(
        (reopened.dump() as { plugins: Record<string, { enabled?: boolean }> })
          .plugins["example.local"]?.enabled,
      ).toBe(false);
      const prefs = JSON.parse(
        await readFile(join(root, "prefs.json"), "utf8"),
      );
      expect(prefs.installed.map((item: { id: string }) => item.id)).toEqual([
        "example.renamed",
      ]);
    } finally {
      await reopened.close();
    }
  });
  it("still reports genuine plugin discovery failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "pal-plugin-test-"));
    roots.push(root);
    const plugins = join(root, "catalog");
    const broken = join(plugins, "broken-plugin");
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, "package.json"), "{broken");
    const service = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
      [],
      { pluginDirectories: [plugins] },
    );
    try {
      await service.initialize();
      expect(service.list("").errors).toEqual([
        expect.objectContaining({ id: "broken-plugin" }),
      ]);
      expect(service.list("").configurationDiagnostics).toEqual([]);
    } finally {
      await service.close();
    }
  });
  it("keeps stale global configuration out of plugin load failures", async () => {
    const { root, service } = await setup();
    const ids = ["example.schedule", "example.workflow", "pal.imagegen"];
    await writeFile(
      join(root, "config.yml"),
      JSON.stringify({
        version: 1,
        profiles: {
          default: {
            plugins: Object.fromEntries(
              ids.map((id) => [id, { enabled: true }]),
            ),
          },
        },
      }),
    );
    try {
      await service.refresh();
      const snapshot = service.list("one");
      expect(snapshot.errors).toEqual([]);
      expect(snapshot.plugins).toEqual([]);
      expect(snapshot.configurationDiagnostics).toEqual([]);
      for (const id of ids)
        expect(service.dump()).toHaveProperty(["plugins", id]);
    } finally {
      await service.close();
    }
  });

  it("reports broken project configuration separately from plugin discovery", async () => {
    const { service, projects } = await setup();
    const directory = join(await service.config.target("one"), "..");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "config.yml"), "version: [broken");
    try {
      await service.refresh();
      expect(service.list("one").errors).toEqual([]);
      expect(service.list("one").configurationDiagnostics).toEqual([
        expect.objectContaining({ level: "project", severity: "error" }),
      ]);
      expect(service.list("two").configurationDiagnostics).toEqual([]);
    } finally {
      await service.close();
    }
  });
  it("enforces global activation across projects and rejects project writes", async () => {
    const { directory, service, projects } = await setup("global");
    try {
      await service.importDirectory(directory);
      await expect(
        service.setEnabled("example.local", "one", true),
      ).rejects.toThrow("globally");
      const legacyConfig = join(projects[0]!.path, ".pal");
      await mkdir(legacyConfig, { recursive: true });
      await writeFile(
        join(legacyConfig, "config.yml"),
        JSON.stringify({
          version: 1,
          profiles: {
            default: { plugins: { "example.local": { enabled: false } } },
          },
        }),
      );
      await service.setEnabled("example.local", null, true);
      for (const id of ["one", "two"])
        expect(service.list(id).plugins[0]).toMatchObject({
          effectiveEnabled: true,
          projectOverride: null,
        });
      await expect(
        service.setEnabled("example.local", "one", false),
      ).rejects.toThrow("globally");
      await expect(
        service.setEnabled("example.local", "one", null),
      ).rejects.toThrow("globally");
      await service.setEnabled("example.local", null, false);
      for (const id of ["one", "two"])
        expect(service.list(id).plugins[0]?.effectiveEnabled).toBe(false);
    } finally {
      await service.close();
    }
  });
  it("does not stop a plugin when persisting uninstall intent fails", async () => {
    const { root, directory, service, registry } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", null, true);
    expect(registry.entries()).toHaveLength(1);
    const previous = await readFile(join(root, "prefs.json"), "utf8");
    const save = vi
      .spyOn(
        service as unknown as {
          savePreferences: (next: unknown) => Promise<void>;
        },
        "savePreferences",
      )
      .mockRejectedValueOnce(new Error("preferences unavailable"));
    try {
      await expect(service.uninstall("example.local")).rejects.toThrow(
        "preferences unavailable",
      );
      expect(await readFile(join(root, "prefs.json"), "utf8")).toBe(previous);
      expect(registry.entries()).toHaveLength(1);
      expect(service.list("one").plugins[0]?.effectiveEnabled).toBe(true);
      await service.uninstall("example.local");
      expect(registry.entries()).toHaveLength(0);
    } finally {
      save.mockRestore();
      await service.close();
    }
  });
  it("clears project enablement during uninstall so reinstall cannot revive it", async () => {
    const { root, directory, service, projects } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", "one", true);
    expect(service.list("one").plugins[0]?.effectiveEnabled).toBe(true);
    await service.uninstall("example.local");
    const layer = await readFile(await service.config.target("one"), "utf8");
    expect(layer).not.toContain("example.local");
    await expect(
      stat(await service.config.target("two")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await service.importDirectory(directory);
    expect(service.list("one").plugins[0]?.effectiveEnabled).toBe(false);
    await service.close();
    const reopened = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
      [],
      { projects: () => projects },
    );
    try {
      await reopened.initialize();
      expect(reopened.list("one").plugins[0]?.effectiveEnabled).toBe(false);
    } finally {
      await reopened.close();
    }
  });
  it("retries runtime removal after the uninstall intent is committed", async () => {
    const { root, directory, service, registry } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", null, true);
    const remove = vi.spyOn(service["runtime"], "remove");
    remove.mockRejectedValueOnce(new Error("adapter cleanup unavailable"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(service.uninstall("example.local")).rejects.toMatchObject({
        code: "INVALID_STATE",
        source: "plugin-lifecycle",
        retryable: true,
        cause: expect.any(Error),
      });
      expect(registry.entries()).toHaveLength(0);
      expect(
        JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
          .pendingCompositionDisable,
      ).toEqual(["example.local"]);
      await expect(service.importDirectory(directory)).rejects.toThrow(
        "Plugin already installed",
      );
      await expect(
        service.setEnabled("example.local", null, true),
      ).rejects.toThrow("Plugin uninstall must be retried");
      expect(
        JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
          .pendingCompositionDisable,
      ).toEqual(["example.local"]);
      await service.uninstall("example.local");
      expect(service.list("one").plugins).toEqual([]);
      expect(registry.entries()).toHaveLength(0);
      expect(
        JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
          .pendingCompositionDisable,
      ).toEqual([]);
    } finally {
      remove.mockRestore();
      logged.mockRestore();
      await service.close();
    }
  });
  it("retries post-removal refresh without treating the plugin as missing", async () => {
    const { root, directory, service, registry } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", null, true);
    const refresh = vi.spyOn(service, "refresh");
    refresh.mockRejectedValueOnce(new Error("composition read unavailable"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(service.uninstall("example.local")).rejects.toMatchObject({
        code: "INVALID_STATE",
        source: "plugin-lifecycle",
        retryable: true,
        cause: expect.any(Error),
      });
      expect(registry.entries()).toHaveLength(0);
      await expect(service.importDirectory(directory)).rejects.toThrow(
        "Plugin uninstall refresh must be retried",
      );
      expect(
        JSON.parse(await readFile(join(root, "prefs.json"), "utf8")).installed,
      ).toEqual([]);
      await service.uninstall("example.local");
      await service.importDirectory(directory);
      expect(service.list("one").plugins[0]?.effectiveEnabled).toBe(false);
    } finally {
      refresh.mockRestore();
      logged.mockRestore();
      await service.close();
    }
  });
  it("recovers an interrupted post-removal refresh on restart", async () => {
    const { root, directory, service, projects } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", "one", true);
    vi.spyOn(service, "refresh").mockRejectedValueOnce(
      new Error("composition read unavailable"),
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(service.uninstall("example.local")).rejects.toMatchObject({
      code: "INVALID_STATE",
      source: "plugin-lifecycle",
      retryable: true,
    });
    logged.mockRestore();
    await service.close();
    const reopened = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
      [],
      { projects: () => projects },
    );
    try {
      await reopened.initialize();
      expect(reopened.list("one").plugins).toEqual([]);
      await reopened.importDirectory(directory);
      expect(reopened.list("one").plugins[0]?.effectiveEnabled).toBe(false);
    } finally {
      await reopened.close();
    }
  });
  it("replays project-layer cleanup after a failed uninstall write", async () => {
    const { root, directory, service, projects, registry } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", "one", true);
    const projectLayer = await service.config.target("one");
    const original = service["writeLayer"].bind(service);
    const failed = new Error("project layer unavailable");
    const write = vi
      .spyOn(
        service as unknown as {
          writeLayer: typeof original;
        },
        "writeLayer",
      )
      .mockImplementation((path, id, enabled) =>
        path === projectLayer
          ? Promise.reject(failed)
          : original(path, id, enabled),
      );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(service.uninstall("example.local")).rejects.toMatchObject({
        code: "INVALID_STATE",
        source: "plugin-lifecycle",
        retryable: true,
      });
      expect(registry.entries()).toHaveLength(0);
      expect(service.list("one").plugins).toEqual([]);
      expect(
        JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
          .pendingCompositionDisable,
      ).toEqual(["example.local"]);
      await expect(service.importDirectory(directory)).rejects.toThrow(
        "Plugin uninstall refresh must be retried",
      );
      write.mockRestore();
      await service.close();
      const reopened = new PluginService(
        join(root, "prefs.json"),
        join(root, "storage"),
        new ToolRegistry(),
        [],
        { projects: () => projects },
      );
      try {
        await reopened.initialize();
        expect(
          JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
            .pendingCompositionDisable,
        ).toEqual([]);
        expect(await readFile(projectLayer, "utf8")).not.toContain(
          "example.local",
        );
        await reopened.importDirectory(directory);
        expect(reopened.list("one").plugins[0]?.effectiveEnabled).toBe(false);
      } finally {
        await reopened.close();
      }
    } finally {
      write.mockRestore();
      logged.mockRestore();
    }
  });
  it("keeps a discovered plugin inactive while uninstall cleanup is pending", async () => {
    const { root, directory, service, projects } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", null, true);
    await service.close();
    const prefsPath = join(root, "prefs.json");
    const prefs = JSON.parse(await readFile(prefsPath, "utf8"));
    await writeFile(
      prefsPath,
      JSON.stringify({
        ...prefs,
        pendingGrantRevocation: ["example.local"],
      }),
    );
    const registry = new ToolRegistry();
    const reopened = new PluginService(
      prefsPath,
      join(root, "storage"),
      registry,
      [],
      { projects: () => projects },
    );
    const revoke = vi
      .spyOn(reopened["grants"], "revoke")
      .mockRejectedValue(new Error("grant store unavailable"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await reopened.initialize();
      expect(reopened.list("one").plugins[0]).toMatchObject({
        granted: false,
        effectiveEnabled: false,
      });
      expect(registry.entries()).toHaveLength(0);
      await expect(
        reopened.setEnabled("example.local", null, true),
      ).rejects.toThrow("grant store unavailable");
      expect(registry.entries()).toHaveLength(0);
      revoke.mockRestore();
      await reopened.setEnabled("example.local", null, true);
      expect(reopened.list("one").plugins[0]?.effectiveEnabled).toBe(true);
    } finally {
      logged.mockRestore();
      await reopened.close();
    }
  });
  it("defers a failed composition disable without leaving the plugin running", async () => {
    const { root, directory, service, projects, registry } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", null, true);
    expect(registry.entries()).toHaveLength(1);
    const failed = new Error("composition store unavailable");
    vi.spyOn(
      service as unknown as {
        writeLayer: (...args: unknown[]) => Promise<void>;
      },
      "writeLayer",
    )
      .mockRejectedValueOnce(failed)
      .mockRejectedValueOnce(failed);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(service.uninstall("example.local")).rejects.toMatchObject({
        code: "INVALID_STATE",
        source: "plugin-lifecycle",
        retryable: true,
      });
      expect(registry.entries()).toHaveLength(0);
      expect(service.list("one").plugins).toEqual([]);
      expect(
        JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
          .pendingCompositionDisable,
      ).toEqual(["example.local"]);
      await expect(service.importDirectory(directory)).rejects.toThrow(
        "Plugin uninstall refresh must be retried",
      );
      const reopened = new PluginService(
        join(root, "prefs.json"),
        join(root, "storage"),
        new ToolRegistry(),
        [],
        { projects: () => projects },
      );
      try {
        await reopened.initialize();
        expect(reopened.list("one").plugins).toEqual([]);
        expect(
          JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
            .pendingCompositionDisable,
        ).toEqual([]);
        expect(await readFile(join(root, "config.yml"), "utf8")).toContain(
          "enabled: false",
        );
      } finally {
        await reopened.close();
      }
    } finally {
      logged.mockRestore();
    }
  });
  it("defers failed grant revocation and blocks reuse of the old grant", async () => {
    const { root, directory, service, projects } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", null, true);
    await service.setEnabled("example.local", null, false);
    const failed = new Error("grant store unavailable");
    vi.spyOn(service["grants"], "revoke")
      .mockRejectedValueOnce(failed)
      .mockRejectedValueOnce(failed);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(service.uninstall("example.local")).rejects.toMatchObject({
        code: "INVALID_STATE",
        source: "plugin-lifecycle",
        retryable: true,
      });
      expect(service.list("one").plugins).toEqual([]);
      expect(
        JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
          .pendingGrantRevocation,
      ).toEqual(["example.local"]);
      await expect(service.importDirectory(directory)).rejects.toThrow(
        "Plugin uninstall refresh must be retried",
      );
      const reopened = new PluginService(
        join(root, "prefs.json"),
        join(root, "storage"),
        new ToolRegistry(),
        [],
        { projects: () => projects },
      );
      try {
        await reopened.initialize();
        expect(
          JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
            .pendingGrantRevocation,
        ).toEqual([]);
        expect(
          JSON.parse(
            await readFile(join(root, "prefs.json.grants.json"), "utf8"),
          ).granted,
        ).toEqual({});
      } finally {
        await reopened.close();
      }
    } finally {
      logged.mockRestore();
    }
  });
  it("retries deferred config cleanup and blocks reinstall until it finishes", async () => {
    const { root, directory, manifest, service, projects } = await setup();
    await writePluginPackage(directory, {
      ...manifest,
      config: {
        greeting: { type: "string", title: "Greeting", default: "hello" },
      },
    });
    await service.importDirectory(directory);
    await service.updateConfig({
      id: "example.local",
      projectId: null,
      revision: 0,
      overrides: { greeting: "custom" },
    });
    const failed = new Error("config store unavailable");
    vi.spyOn(service.config, "forget")
      .mockRejectedValueOnce(failed)
      .mockRejectedValueOnce(failed);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(service.uninstall("example.local")).rejects.toMatchObject({
        code: "INVALID_STATE",
        source: "plugin-lifecycle",
        retryable: true,
      });
      expect(service.list("one").plugins).toEqual([]);
      expect(
        JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
          .pendingConfigCleanup,
      ).toEqual(["example.local"]);
      await expect(service.importDirectory(directory)).rejects.toThrow(
        "Plugin uninstall refresh must be retried",
      );
      const reopened = new PluginService(
        join(root, "prefs.json"),
        join(root, "storage"),
        new ToolRegistry(),
        [],
        { projects: () => projects },
      );
      try {
        await reopened.initialize();
        expect(
          JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
            .pendingConfigCleanup,
        ).toEqual([]);
        expect(
          parse(await readFile(join(root, "config.yml"), "utf8"))?.profiles
            ?.default?.plugins?.[manifest.id]?.config,
        ).toBeUndefined();
      } finally {
        await reopened.close();
      }
    } finally {
      logged.mockRestore();
    }
  });
  it("does not persist or retain a plugin when import refresh fails", async () => {
    const { root, directory, service } = await setup();
    vi.spyOn(service, "refresh").mockRejectedValueOnce(
      new Error("composition unavailable"),
    );
    await expect(service.importDirectory(directory)).rejects.toThrow(
      "composition unavailable",
    );
    await expect(stat(join(root, "prefs.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(service.list("one").plugins).toEqual([]);
    await service.importDirectory(directory);
    expect(service.list("one").plugins).toHaveLength(1);
  });
  it("starts the exact app-shipped core source with declared permissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "pal-core-trust-"));
    roots.push(root);
    const plugins = join(root, "plugins");
    const core = join(plugins, "core");
    const other = join(root, "other");
    await mkdir(core, { recursive: true });
    await mkdir(other);
    await writePluginPackage(core, {
      declarations: {},
      apiVersion: 1,
      id: "example.core",
      name: "Core",
      version: "1.0.0",
      main: "index.cjs",
      permissions: ["pal.fs.read"],
    });
    await writeFile(
      join(core, "index.cjs"),
      "exports.activate = async () => ({});",
    );
    const defaults = join(root, "default.yml");
    await writeFile(
      defaults,
      "version: 1\nprofiles:\n  default:\n    plugins:\n      example.core: { enabled: true }\n",
    );
    const service = (name: string, trustedPath: string) =>
      new PluginService(
        join(root, `${name}.json`),
        join(root, `${name}-storage`),
        new ToolRegistry(),
        [],
        {
          pluginDirectories: [plugins],
          defaultComposition: defaults,
          trustedBundled: { "example.core": trustedPath },
        },
      );
    await writeFile(
      join(root, "trusted.json"),
      JSON.stringify({
        installed: [
          {
            id: "example.core",
            directory: other,
            manifest: "{}",
            kind: "plugin",
          },
        ],
      }),
    );
    const trusted = service("trusted", core);
    const unmatched = service("unmatched", other);
    try {
      await trusted.initialize();
      await unmatched.initialize();
      expect(trusted.list("project").plugins[0]).toMatchObject({
        granted: true,
        state: "active",
      });
      expect(
        JSON.parse(await readFile(join(root, "trusted.json"), "utf8"))
          .installed,
      ).toHaveLength(1);
      expect(trusted.list("project").errors).toEqual([
        expect.objectContaining({ id: "example.core" }),
      ]);
      expect(unmatched.list("project").plugins[0]).toMatchObject({
        granted: false,
        pendingGrant: true,
        state: "inactive",
      });
    } finally {
      await trusted.close();
      await unmatched.close();
    }
  });
  it("persists global defaults and project overrides, removes without deleting source", async () => {
    const { root, directory, service, registry, projects } = await setup();
    await service.importDirectory(directory);
    expect(registry.entries()).toHaveLength(0);
    await service.setEnabled("example.local", "one", true);
    expect(service.list("one").plugins[0]?.effectiveEnabled).toBe(true);
    expect(service.list("two").plugins[0]?.effectiveEnabled).toBe(false);
    // A project's own layer travels with the project, so a fresh service that
    // is handed the same projects resolves the same result.
    const reopened = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
      [],
      { projects: () => projects },
    );
    await reopened.initialize();
    expect(reopened.list("one").plugins[0]?.effectiveEnabled).toBe(true);
    await service.setEnabled("example.local", null, true);
    await service.setEnabled("example.local", "one", false);
    expect(service.list("one").plugins[0]?.effectiveEnabled).toBe(false);
    expect(service.list("two").plugins[0]?.effectiveEnabled).toBe(true);
    await service.setEnabled("example.local", "one", null);
    expect(service.list("one").plugins[0]?.effectiveEnabled).toBe(true);
    await service.uninstall("example.local");
    expect(registry.entries()).toHaveLength(0);
    expect(
      JSON.parse(await readFile(join(root, "prefs.json"), "utf8"))
        .pendingCompositionDisable,
    ).toEqual([]);
    expect((await localPluginSource(directory)).manifest.id).toBe(
      "example.local",
    );
    await reopened.close();
  });
  it("stops resolving a project once it is no longer known", async () => {
    const { service, registry, projects, directory } = await setup();
    await service.importDirectory(directory);
    await service.setEnabled("example.local", "one", true);
    expect(registry.entries()).toHaveLength(1);
    // The project is gone from the app, so its layer is no longer merged in.
    projects.splice(
      projects.findIndex((item) => item.id === "one"),
      1,
    );
    await service.forgetProject("one");
    expect(registry.entries()).toHaveLength(0);
    expect(service.list("one").plugins[0]?.effectiveEnabled).toBe(false);
  });
  it("does not evaluate code during discovery and reports activation errors", async () => {
    const { directory, service } = await setup();
    await writeFile(
      join(directory, "index.cjs"),
      "throw new Error('broken plugin')",
    );
    await service.importDirectory(directory);
    expect(service.list("one").plugins[0]?.state).toBe("inactive");
    await service.setEnabled("example.local", null, true);
    expect(service.list("one").plugins[0]?.error).toContain("broken plugin");
  });
  it("rejects entry traversal, manifest changes and duplicate imports", async () => {
    const { root, directory, manifest, service } = await setup();
    await service.importDirectory(directory);
    await expect(service.importDirectory(directory)).rejects.toThrow(
      "already installed",
    );
    const source = await localPluginSource(directory);
    await writePluginPackage(directory, { ...manifest, name: "Changed" });
    await expect(source.load()).rejects.toThrow("Plugin declaration changed");
    await writeFile(
      join(root, "outside.cjs"),
      "exports.activate = async()=>{}",
    );
    await writePluginPackage(directory, {
      ...manifest,
      main: "../outside.cjs",
    });
    await expect(localPluginSource(directory)).rejects.toThrow(
      "package resource path",
    );
  });
});

it("uninstalls optional development plugins persistently without deleting source; protects core", async () => {
  const { root, directory, service } = await setup();
  await service.close();
  const create = () =>
    new PluginService(
      join(root, "dev-prefs.json"),
      join(root, "dev-storage"),
      new ToolRegistry(),
      [],
      { pluginDirectories: [root], removableDirectories: ["plugin"] },
    );
  const dev = create();
  await dev.initialize();
  expect(
    dev.list("one").plugins.find((p) => p.manifest.id === "example.local")
      ?.removable,
  ).toBe(true);
  await dev.uninstall("example.local");
  await dev.close();
  expect((await localPluginSource(directory)).manifest.id).toBe(
    "example.local",
  );
  const restarted = create();
  await restarted.initialize();
  expect(
    restarted
      .list("one")
      .plugins.some((p) => p.manifest.id === "example.local"),
  ).toBe(false);
  await restarted.importDirectory(directory);
  expect(
    restarted
      .list("one")
      .plugins.some((p) => p.manifest.id === "example.local"),
  ).toBe(true);
  await restarted.close();
  const core = new PluginService(
    join(root, "core-prefs.json"),
    join(root, "core-storage"),
    new ToolRegistry(),
    [],
    { pluginDirectories: [root] },
  );
  await core.initialize();
  await expect(core.uninstall("example.local")).rejects.toThrow("Core plugins");
  await core.close();
});

describe("development plugin overrides", () => {
  it("respects global and project switches across development reloads", async () => {
    const { service, directory, manifest, registry } = await setup(
      "scoped",
      true,
    );
    const source = await localPluginSource(directory);
    const effective = (project: string) =>
      service
        .list(project)
        .plugins.find((item) => item.manifest.id === manifest.id)
        ?.effectiveEnabled;
    try {
      await service.deployDevelopment("client", [source]);
      expect(effective("one")).toBe(true);
      await service.setEnabled(manifest.id, "one", false);
      expect(effective("one")).toBe(false);
      expect(effective("two")).toBe(true);
      await service.setEnabled(manifest.id, null, false);
      expect(effective("two")).toBe(false);
      expect(registry.entries()).toEqual([]);
      await service.deployDevelopment("client", [source]);
      expect(effective("one")).toBe(false);
      expect(effective("two")).toBe(false);
      await service.setEnabled(manifest.id, null, true);
      expect(effective("two")).toBe(true);
      expect(effective("one")).toBe(false);
    } finally {
      await service.close();
    }
  });
  it("rejects development injection by default", async () => {
    const { service, directory } = await setup();
    try {
      await expect(
        service.deployDevelopment("client", [
          await localPluginSource(directory),
        ]),
      ).rejects.toThrow("disabled");
    } finally {
      await service.close();
    }
  });
  it("reloads, rolls back failed activation, and restores the installed source without persisting development grants", async () => {
    const { service, directory, root, manifest } = await setup("global", true);
    await service.importDirectory(directory);
    await service.setEnabled(manifest.id, null, true);
    const before = await readFile(join(root, "prefs.json"), "utf8");
    async function candidate(name: string, broken = false) {
      const folder = join(root, name);
      await mkdir(folder);
      await writePluginPackage(folder, { ...manifest, name, tools: [] });
      await writeFile(
        join(folder, "index.cjs"),
        broken
          ? "exports.activate = async () => { throw new Error('broken activation'); };"
          : "exports.activate = async () => ({});",
      );
      return localPluginSource(folder);
    }
    try {
      await service.deployDevelopment("client", [await candidate("first")]);
      expect(
        service.list("one").plugins.find((p) => p.manifest.id === manifest.id)
          ?.manifest.name,
      ).toBe("first");
      await expect(
        service.deployDevelopment("other", [await candidate("other")]),
      ).rejects.toThrow("another developer");
      await expect(
        service.deployDevelopment("client", [await candidate("broken", true)]),
      ).rejects.toThrow("Development activation failed");
      expect(
        service.list("one").plugins.find((p) => p.manifest.id === manifest.id),
      ).toMatchObject({ state: "active", manifest: { name: "first" } });
      await service.detachDevelopment("client");
      expect(
        service.list("one").plugins.find((p) => p.manifest.id === manifest.id),
      ).toMatchObject({ state: "active", manifest: { name: "Local" } });
      expect(await readFile(join(root, "prefs.json"), "utf8")).toBe(before);
    } finally {
      await service.close();
    }
  });
});
