import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
} from "@anypal/plugin-host";
import { SkillsClient } from "@anypal/plugin-sdk/skills";
import { AgentToolsClient } from "@anypal/plugin-sdk/agent-tools";
import { McpClient } from "@anypal/plugin-sdk/connectors";
import { WorkspaceResourceClient } from "@anypal/plugin-sdk/workspace-resources";
import type {
  ServiceCallScope,
  PluginContext,
  ToolCall,
  ToolContext,
} from "@anypal/contracts";
import { localPluginSource } from "../../src/main/plugins/local-plugin-source";
import { currentServiceHandle } from "../../src/main/plugins/current-service-handle";
import { startConversationRuntime } from "./conversation-runtime";

/** One real catalog for records, skills, connectors, tools and workspace resources. */
export async function extensionOwnerFixture(
  root: string,
  options: { sources?: readonly PluginSource[] } = {},
) {
  const owner = await startConversationRuntime({ root, content: true });
  const runtime = owner.runtime;
  let workspace = process.cwd();
  while (!existsSync(join(workspace, "plugins/skills/package.json"))) {
    const parent = dirname(workspace);
    if (parent === workspace) throw new Error("Run inside the PAL workspace");
    workspace = parent;
  }
  for (const name of [
    "skills",
    "connectors",
    "agent-tools",
    "workspaces",
    "extensions",
  ]) {
    runtime.add(await localPluginSource(join(workspace, "plugins", name)));
  }
  for (const source of options.sources ?? []) runtime.add(source);
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.extensions-platform",
      name: "Secure storage primitive",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: ["pal.storage.read", "pal.storage.write"],
      provides: {
        "test.extensions-platform.secure": {
          contract: "pal.platform.secure-storage",
          apiVersion: 1,
        },
      },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "test.extensions-platform.secure": {
            contract: "pal.platform.secure-storage",
            apiVersion: 1,
            methods: {
              status: {
                requiredPermissions: ["pal.storage.read"],
                call: async () => ({ available: true }),
              },
              encrypt: {
                requiredPermissions: ["pal.storage.write"],
                call: async (input) => ({
                  ciphertext: Buffer.from(
                    (input as { value: string }).value,
                  ).toString("base64"),
                }),
              },
              decrypt: {
                requiredPermissions: ["pal.storage.read"],
                call: async (input) => ({
                  value: Buffer.from(
                    (input as { ciphertext: string }).ciphertext,
                    "base64",
                  ).toString(),
                }),
              },
            },
          },
        },
      }),
    }),
  });
  let host!: PluginContext;
  const aliases = {
    skills: "pal.skills.catalog",
    instructions: "pal.skills.instructions",
    skillManagement: "pal.skills.management",
    tools: "pal.agent-tools.execution",
    toolManagement: "pal.agent-tools.management",
    toolCatalog: "pal.agent-tools.catalog",
    connectors: "pal.connectors.catalog",
    connectorOperations: "pal.connectors.operations",
    resources: "pal.workspaces.resources",
    leases: "pal.workspaces.leases",
  };
  const source: PluginSource = {
    manifest: parsePluginManifest({
      id: "test.extensions-consumer",
      name: "Public extension consumer",
      apiVersion: 1,
      version: "1",
      main: "test",
      declarations: {},
      permissions: [
        "pal.skills.read",
        "pal.skills.manage",
        "pal.agent-tools.execute",
        "pal.agent-tools.manage",
        "pal.agent-tools.read",
        "pal.connectors.read",
        "pal.connectors.write",
        "pal.storage.read",
        "pal.storage.write",
        "pal.fs.read",
        "pal.fs.write",
        "pal.network.fetch",
        "pal.process.spawn",
        "pal.workspace-resources.manage",
        "pal.workspace-resources.use",
      ],
      consumes: Object.fromEntries(
        Object.entries(aliases).map(([alias, contract]) => [
          alias,
          {
            contract,
            apiVersion: 1,
            autoBind: true,
            ...(alias === "tools" || alias === "leases"
              ? { transport: "reference" }
              : {}),
          },
        ]),
      ),
    }),
    load: async () => ({
      activate: async (context) => {
        host = context;
      },
    }),
  };
  runtime.add(source);
  const selected = new Set(runtime.list().map((entry) => entry.manifest.id));
  await runtime.reconcile(selected);
  const errors = runtime.list().filter((entry) => entry.state !== "active");
  if (errors.length)
    throw new Error(
      errors.map((entry) => `${entry.manifest.id}: ${entry.error}`).join("\n"),
    );
  const handle = (alias: keyof typeof aliases) =>
    currentServiceHandle(() =>
      runtime.serviceHandle(source.manifest.id, alias),
    );
  const skills = (scope?: ServiceCallScope) =>
    new SkillsClient(
      {
        catalog: handle("skills"),
        instructions: handle("instructions"),
        management: handle("skillManagement"),
      },
      scope,
    );
  const manager = new AgentToolsClient({
    catalog: handle("toolCatalog"),
    execution: handle("tools"),
    management: handle("toolManagement"),
  });
  const mcp = new McpClient({
    catalog: handle("connectors"),
    operations: handle("connectorOperations"),
  });
  const resources = new WorkspaceResourceClient(
    handle("resources"),
    handle("leases"),
  );
  await manager.setApprovalMode("full");
  for (const id of [
    "extensions_manage",
    "attachment_read",
    "skill_execute",
    "skill_resource_read",
  ])
    await manager.setLoadingMode(id, "resident");
  const invoke = async (call: ToolCall, context: ToolContext) => {
    const executor = await manager.openExecutor(context);
    try {
      return await executor.execute(call, context);
    } finally {
      await executor.close();
    }
  };
  return {
    ...owner,
    host,
    skills,
    manager,
    mcp,
    resources,
    selected,
    invoke,
    async restart(ids: readonly string[]) {
      for (const id of ids) selected.delete(id);
      await runtime.reconcile(selected);
      for (const id of ids) selected.add(id);
      await runtime.reconcile(selected);
    },
  };
}
