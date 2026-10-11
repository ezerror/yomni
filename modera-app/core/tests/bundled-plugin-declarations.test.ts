import { expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { AgentPluginRuntime, ToolRegistry } from "@modera/agent-host";
import { unpackBundledPlugins } from "../apps/desktop/src/main/plugins/bundled-plugin-packages";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

it("activates every locked bundled artifact under strict declarations and revokes its contributions", async () => {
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
    for (const plugin of lock.plugins)
      runtime.add(await localPluginSource(join(unpacked, plugin.directory)));
    await runtime.reconcile(new Set(lock.plugins.map((plugin) => plugin.id)));
    expect(
      runtime.list().map((plugin) => ({
        id: plugin.manifest.id,
        state: plugin.state,
        error: plugin.error,
      })),
    ).toEqual(
      lock.plugins.map((plugin) => ({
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
