import { expect, it } from "vitest";
import { parse } from "yaml";
import { mkdtemp, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { AgentPluginRuntime, ToolRegistry } from "@modera/agent-host";
import { unpackBundledPlugins } from "../apps/desktop/src/main/plugins/bundled-plugin-packages";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

it("validates every locked artifact, activates the shipped defaults and revokes their contributions", async () => {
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
    const shipped = lock.plugins.filter((plugin) => wanted.has(plugin.id));
    expect(shipped).toHaveLength(wanted.size);
    for (const plugin of shipped)
      runtime.add(await localPluginSource(join(unpacked, plugin.directory)));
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
        state: "active",
        error: undefined,
      })),
    );
    expect(tools.entries().length).toBeGreaterThan(0);
    expect(runtime.ui.list("p").length).toBeGreaterThan(0);
    await runtime.reconcile(new Set());
    expect(tools.entries()).toEqual([]);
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
