import {
  FILE_COMMAND_DEFINITIONS,
  PROCESS_COMMAND_DEFINITIONS,
} from "@modera/contracts";
import { registerFileNavigation } from "../apps/desktop/src/main/plugins/navigation/file-navigation-service";
import { registerClipboardCommands } from "../apps/desktop/src/main/plugins/clipboard/clipboard-command-service";
import { expect, it, vi } from "vitest";
import { parse } from "yaml";
import { mkdtemp, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { AgentPluginRuntime, ToolRegistry } from "@modera/agent-host";
import { unpackBundledPlugins } from "../apps/desktop/src/main/plugins/bundled-plugin-packages";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

it("blocks unmigrated locked plugins before loading code and activates declared defaults", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-bundled-declarations-"));
  const tools = new ToolRegistry();
  const runtime = new AgentPluginRuntime(
    tools,
    () => true,
    async (id) => {
      const directory = join(root, "storage", id);
      await mkdir(directory, { recursive: true });
      return directory;
    },
  );
  registerFileNavigation(runtime);
  registerClipboardCommands(runtime, () => {});
  for (const [owner, definitions] of [
    ["fs", FILE_COMMAND_DEFINITIONS],
    ["process", PROCESS_COMMAND_DEFINITIONS],
  ] as const)
    runtime.commands.register(
      owner,
      definitions.map((definition) => ({
        ...definition,
        run: async () => undefined,
      })),
      new AbortController().signal,
      true,
    );
  for (const [owner, ids] of [
    ["files", ["files.add-to-chat", "files.save-as"]],
    ["browser", ["browser.open"]],
  ] as const)
    runtime.commands.register(
      owner,
      ids.map((id) => ({
        id,
        title: id,
        visibility: "public" as const,
        inputSchema: { type: "object" },
        requiredPermissions: [],
        run: async () => undefined,
      })),
      new AbortController().signal,
      true,
    );
  try {
    // Supply host external dependencies to both CommonJS and dynamic imports in this isolated fixture.
    await symlink(
      resolve("node_modules"),
      join(root, "node_modules"),
      "junction",
    );
    const packageRoot = resolve("core/plugin-packages");
    const lock = JSON.parse(
      await readFile(join(packageRoot, "lock.json"), "utf8"),
    ) as { plugins: { id: string; directory: string }[] };
    const host = JSON.parse(
      await readFile(resolve("package.json"), "utf8"),
    ) as { version: string };
    const unpacked = await unpackBundledPlugins(
      packageRoot,
      join(root, "cache"),
      host.version,
    );
    const defaults = parse(
      await readFile(resolve("core/config/default.yml"), "utf8"),
    ).profiles.default.plugins;
    const wanted = new Set(
      Object.keys(defaults).filter((id) => id !== "modera.find-skills"),
    );
    const blocked = [
      "modera.boot-animation",
      "modera.default-agent",
      "modera.filesystem",
      "modera.kanban",
      "modera.pets",
      "modera.scheduler",
      "modera.thoughtdag",
    ];
    for (const plugin of lock.plugins) {
      const source = await localPluginSource(join(unpacked, plugin.directory));
      expect(!source.manifest.declarations, plugin.id).toBe(
        blocked.includes(plugin.id),
      );
    }
    const shipped = lock.plugins.filter(
      (plugin) => wanted.has(plugin.id) || blocked.includes(plugin.id),
    );
    const loads = new Map<string, ReturnType<typeof vi.fn>>();
    for (const plugin of shipped) {
      const source = await localPluginSource(join(unpacked, plugin.directory));
      expect(!source.manifest.declarations).toBe(blocked.includes(plugin.id));
      const load = vi.fn(source.load);
      loads.set(plugin.id, load);
      runtime.add({ ...source, load });
    }
    // The file panel declares a callable command from the terminal provider.
    await runtime.reconcile(new Set(["pal.terminal"]));
    await runtime.reconcile(new Set(shipped.map((plugin) => plugin.id)));
    expect(
      runtime.list().map((plugin) => ({
        id: plugin.manifest.id,
        state: plugin.state,
        error: plugin.error,
      })),
    ).toEqual(
      shipped.map((plugin) => ({
        id: plugin.id,
        state: blocked.includes(plugin.id) ? "error" : "active",
        error: blocked.includes(plugin.id)
          ? expect.stringContaining("Plugin migration required")
          : undefined,
      })),
    );
    for (const id of blocked) {
      expect(loads.get(id)).not.toHaveBeenCalled();
      expect(runtime.available(id, "p")).toBe(false);
      expect(tools.entries().some((entry) => entry.ownerPluginId === id)).toBe(
        false,
      );
      expect(runtime.ui.list("p").some((entry) => entry.owner === id)).toBe(
        false,
      );
      expect(
        runtime.commands.list("p").some((entry) => entry.owner === id),
      ).toBe(false);
    }
    const promptRequest = {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    const sections = await runtime.promptSections.collect(promptRequest);
    for (const plugin of runtime.list()) {
      for (const section of plugin.manifest.promptSections ?? []) {
        const expected =
          plugin.state === "active" &&
          (!section.when ||
            section.when.anyToolAvailable.some((id: string) =>
              tools.enabled(id, promptRequest),
            ));
        expect(
          sections.some(
            (item) =>
              item.owner === plugin.manifest.id && item.id === section.id,
          ),
          plugin.manifest.id,
        ).toBe(expected);
      }
    }
    expect(tools.entries().length).toBeGreaterThan(0);
    expect(runtime.ui.list("p").length).toBeGreaterThan(0);
    await runtime.reconcile(new Set());
    expect(tools.entries()).toEqual([]);
    expect(await runtime.promptSections.collect(promptRequest)).toEqual([]);
    expect(runtime.ui.list("p")).toEqual([]);
    expect(runtime.commands.list("p")).toEqual([]);
  } finally {
    await runtime.close();
    const target = relative(resolve(tmpdir()), resolve(root));
    if (!target || target.startsWith("..") || isAbsolute(target))
      throw new Error("Unexpected temporary directory");
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
