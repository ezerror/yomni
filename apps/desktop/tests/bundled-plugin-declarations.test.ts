import {
  FILE_COMMAND_DEFINITIONS,
  PROCESS_COMMAND_DEFINITIONS,
} from "@anypal/contracts";
import { registerFileNavigation } from "../src/main/plugins/navigation/file-navigation-service";
import { registerClipboardCommands } from "../src/main/plugins/clipboard/clipboard-command-service";
import { expect, it, vi } from "vitest";
import { parse } from "yaml";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { ToolRegistry } from "@anypal/agent-host";
import { unpackBundledPlugins } from "../src/main/plugins/bundled-plugin-packages";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { bundledPluginHost } from "./fixtures/bundled-plugin-host";

it("ships only PAL declarations and activates every declared default", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-bundled-declarations-"));
  const tools = new ToolRegistry();
  const { runtime, providerIds } = await bundledPluginHost(root, tools);
  registerFileNavigation(runtime);
  registerClipboardCommands(runtime, () => {});
  for (const [owner, definitions] of [
    ["pal.fs", FILE_COMMAND_DEFINITIONS],
    ["pal.process", PROCESS_COMMAND_DEFINITIONS],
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
    ["pal.files", ["pal.files.add-to-chat", "pal.files.save-as"]],
    ["pal.host.browser", ["pal.host.browser.open"]],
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
    const packageRoot = resolve("plugin-packages");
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
      await readFile(resolve("config/default.yml"), "utf8"),
    ).profiles.default.plugins;
    const wanted = new Set(
      Object.keys(defaults).filter((id) => id !== "pal.find-skills"),
    );
    const excluded = ["pal.boot-animation", "pal.kanban", "pal.thoughtdag"];
    expect(lock.plugins.every((plugin) => plugin.id.startsWith("pal."))).toBe(
      true,
    );
    for (const id of excluded)
      expect(lock.plugins.some((plugin) => plugin.id === id)).toBe(false);
    const packageFiles = await readdir(packageRoot);
    const official = JSON.parse(
      await readFile("config/official-plugins.json", "utf8"),
    );
    const market = JSON.parse(await readFile("market-source.json", "utf8"));
    for (const id of excluded) {
      expect(
        packageFiles.some(
          (name) => name.startsWith(id + "-") && name.endsWith(".pal.tgz"),
        ),
        id,
      ).toBe(false);
      expect(
        official.plugins.some((plugin: { id: string }) => plugin.id === id),
        id,
      ).toBe(false);
      expect(market.packages).not.toContain(
        "@anypal/plugin-" + id.slice("pal.".length),
      );
    }
    for (const plugin of lock.plugins) {
      const source = await localPluginSource(join(unpacked, plugin.directory));
      expect(source.manifest.declarations, plugin.id).toBeDefined();
    }
    const shipped = lock.plugins.filter((plugin) => wanted.has(plugin.id));
    const loads = new Map<string, ReturnType<typeof vi.fn>>();
    for (const plugin of shipped) {
      // The fixture loads actual domain owners too; retain that single source
      // when it is also selected by the locked product composition.
      if (providerIds.includes(plugin.id)) continue;
      const source = await localPluginSource(join(unpacked, plugin.directory));
      expect(source.manifest.declarations).toBeDefined();
      const load = vi.fn(source.load);
      loads.set(plugin.id, load);
      runtime.add({ ...source, load });
    }
    // The file panel declares a callable command from the terminal provider.
    await runtime.reconcile(new Set([...providerIds, "pal.terminal"]));
    await runtime.reconcile(
      new Set([...providerIds, ...shipped.map((plugin) => plugin.id)]),
    );
    expect(
      runtime
        .list()
        .filter((plugin) => wanted.has(plugin.manifest.id))
        .map((plugin) => ({
          id: plugin.manifest.id,
          state: plugin.state,
          error: plugin.error,
        }))
        .sort((left, right) => left.id.localeCompare(right.id)),
    ).toEqual(
      shipped
        .map((plugin) => ({
          id: plugin.id,
          state: "active",
          error: undefined,
        }))
        .sort((left, right) => left.id.localeCompare(right.id)),
    );
    for (const id of providerIds)
      expect(
        runtime.list().find((plugin) => plugin.manifest.id === id)?.state,
        id,
      ).toBe("active");
    for (const id of excluded) {
      expect(loads.has(id)).toBe(false);
      expect(runtime.available(id)).toBe(false);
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
        const collected = sections.find(
          (item) => item.owner === plugin.manifest.id && item.id === section.id,
        );
        // Dynamic providers may have no material for this conversation. Static
        // guidance must appear whenever its declared tool condition is met.
        if (section.mode === "static" || !expected)
          expect(!!collected, plugin.manifest.id).toBe(expected);
        if (collected) {
          expect(expected, plugin.manifest.id).toBe(true);
          expect(
            collected.text.trim().length,
            plugin.manifest.id,
          ).toBeGreaterThan(0);
        }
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
