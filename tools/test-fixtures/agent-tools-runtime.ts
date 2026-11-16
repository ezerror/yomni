import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
  type PluginRuntimeExtension,
} from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  AGENT_TOOLS_CATALOG_CONTRACT,
  AGENT_TOOLS_EXECUTION_CONTRACT,
  AGENT_TOOLS_MANAGEMENT_CONTRACT,
  AGENT_TOOLS_APPROVALS_CONTRACT,
} from "@yomni/contracts/agent-tools";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
const root = fileURLToPath(new URL("../../", import.meta.url)),
  require = createRequire(import.meta.url);
/** Load an already built ordinary CJS package. Never builds or imports its source implementation. */
export function builtOwnerSource(name: string): PluginSource {
  return packagedOwnerSource(join(root, "plugins", name));
}
export function packagedOwnerSource(directory: string): PluginSource {
  const manifest = readPluginManifest(directory);
  return {
    manifest,
    resourcePath: directory,
    load: async () => {
      const entry = require.resolve(resolve(directory, manifest.main));
      delete require.cache[entry];
      return require(entry);
    },
    readFrontend: async (name, path) => {
      const declaration = manifest.frontends?.[name];
      if (!declaration) throw new Error("Frontend not declared");
      return {
        body: new Uint8Array(
          await readFile(join(directory, declaration.root, path)),
        ),
        mime: path.endsWith(".css") ? "text/css" : "text/javascript",
      };
    },
  };
}
/** Real tools owner and ordinary services, shared by independent packages and desktop integration tests. */
export async function agentToolsRuntime(options: {
  sources: readonly PluginSource[];
  toolsSource?: PluginSource;
  root?: string;
  extensions?: readonly PluginRuntimeExtension[];
  configure?: (runtime: PluginRuntime) => Promise<void> | void;
  approvalMode?: "ask" | "smart" | "full";
  consumerPermissions?: readonly string[];
  consumes?: import("@yomni/contracts").PluginManifest["consumes"];
}) {
  const directory =
    options.root ?? (await mkdtemp(join(tmpdir(), "tool-owner-runtime-")));
  const enabled = new Set([
    "yomni.agent-tools",
    "test.tool-consumer",
    ...options.sources.map((source) => source.manifest.id),
  ]);
  const runtime = new PluginRuntime(
    options.extensions ?? [],
    () => true,
    async (id) => {
      const storage = join(directory, "plugin-data", id);
      await mkdir(storage, { recursive: true });
      return storage;
    },
  );
  let consumer!: PluginContext;
  await options.configure?.(runtime);
  runtime.add(options.toolsSource ?? builtOwnerSource("agent-tools"));
  for (const source of options.sources) runtime.add(source);
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.tool-consumer",
      name: "Tool consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions: [
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
        ...(options.consumerPermissions ?? []),
      ],
      declarations: {},
      consumes: {
        catalog: { ...AGENT_TOOLS_CATALOG_CONTRACT, autoBind: true },
        execution: { ...AGENT_TOOLS_EXECUTION_CONTRACT, autoBind: true },
        management: { ...AGENT_TOOLS_MANAGEMENT_CONTRACT, autoBind: true },
        approvals: { ...AGENT_TOOLS_APPROVALS_CONTRACT, autoBind: true },
        ...options.consumes,
      },
    }),
    load: async () => ({
      activate: async (host) => {
        consumer = host;
        return {};
      },
    }),
  });
  try {
    await runtime.reconcile(enabled);
    const failures = runtime
      .list()
      .filter(
        (item) => enabled.has(item.manifest.id) && item.state !== "active",
      );
    if (failures.length)
      throw new Error(
        failures
          .map((item) => `${item.manifest.id}: ${item.error ?? item.state}`)
          .join("; "),
      );
    const client = new AgentToolsClient({
      catalog: consumer.services!.catalog!,
      execution: consumer.services!.execution!,
      management: consumer.services!.management!,
      approvals: consumer.services!.approvals!,
    });
    await client.setApprovalMode(options.approvalMode ?? "full");
    return {
      runtime,
      host: consumer,
      client,
      enabled,
      async disable(id: string) {
        enabled.delete(id);
        await runtime.reconcile(enabled);
      },
      async close() {
        await runtime.close();
        if (!options.root)
          await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await runtime.close();
    if (!options.root) await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
