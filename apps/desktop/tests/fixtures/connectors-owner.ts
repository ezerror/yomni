import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
} from "@yomni/plugin-host";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import {
  ConnectorsClient,
  McpClient,
  CONNECTOR_CATALOG_CONTRACT,
  CONNECTOR_OPERATIONS_CONTRACT,
  CONNECTOR_OAUTH_CONTRACT,
  MCP_CONFIGURATIONS_CONTRACT,
} from "@yomni/plugin-sdk/connectors";
import { TOOL_PROVIDER_CONTRACT } from "@yomni/contracts/tool-provider";
import { localPluginSource } from "../../src/main/plugins/local-plugin-source";
import { currentServiceHandle } from "../../src/main/plugins/current-service-handle";

/** Business code is loaded exclusively from its built CJS package. */
export async function connectorsOwnerFixture(
  root: string,
  options: { sources?: readonly PluginSource[]; manager?: boolean } = {},
) {
  const enabled = new Set([
    "yomni.connectors",
    "test.connectors-platform",
    "test.connectors-consumer",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.connectors-platform",
      name: "Generic secure storage fixture",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: ["yomni.storage.read", "yomni.storage.write"],
      provides: {
        "test.connectors-platform.codec": {
          contract: "yomni.platform.secure-storage",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async () => ({
          services: {
            "test.connectors-platform.codec": {
              contract: "yomni.platform.secure-storage",
              apiVersion: 1,
              methods: {
                status: {
                  requiredPermissions: ["yomni.storage.read"],
                  call: async () => ({ available: true }),
                },
                encrypt: {
                  requiredPermissions: ["yomni.storage.write"],
                  call: async (raw) => ({
                    ciphertext: Buffer.from(
                      (raw as { value: string }).value,
                    ).toString("base64"),
                  }),
                },
                decrypt: {
                  requiredPermissions: ["yomni.storage.read"],
                  call: async (raw) => ({
                    value: Buffer.from(
                      (raw as { ciphertext: string }).ciphertext,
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
  let workspace = process.cwd();
  while (!existsSync(join(workspace, "plugins/connectors/package.json"))) {
    const parent = dirname(workspace);
    if (parent === workspace) throw new Error("Run inside the Yomni workspace");
    workspace = parent;
  }
  runtime.add(await localPluginSource(join(workspace, "plugins/connectors")));
  for (const source of options.sources ?? []) {
    runtime.add(source);
    enabled.add(source.manifest.id);
  }
  if (options.manager) {
    runtime.add(
      await localPluginSource(join(workspace, "plugins/agent-tools")),
    );
    enabled.add("yomni.agent-tools");
  }
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.connectors-consumer",
      name: "Ordinary connectors consumer",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: [
        "yomni.connectors.read",
        "yomni.connectors.write",
        "yomni.connectors.configurations.read",
        "yomni.network.fetch",
        "yomni.process.spawn",
        ...(options.manager
          ? [
              "yomni.agent-tools.read",
              "yomni.agent-tools.execute",
              "yomni.agent-tools.manage",
            ]
          : []),
      ],
      consumes: {
        ...(options.manager
          ? {
              toolCatalog: {
                contract: "yomni.agent-tools.catalog",
                apiVersion: 1,
                autoBind: true,
              },
              toolExecution: {
                contract: "yomni.agent-tools.execution",
                apiVersion: 1,
                transport: "reference" as const,
                autoBind: true,
              },
              toolManagement: {
                contract: "yomni.agent-tools.management",
                apiVersion: 1,
                autoBind: true,
              },
            }
          : {}),
        catalog: { ...CONNECTOR_CATALOG_CONTRACT, autoBind: true },
        operations: { ...CONNECTOR_OPERATIONS_CONTRACT, autoBind: true },
        oauth: { ...CONNECTOR_OAUTH_CONTRACT, autoBind: true },
        configurations: { ...MCP_CONFIGURATIONS_CONTRACT, autoBind: true },
        tools: {
          ...TOOL_PROVIDER_CONTRACT,
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
      },
    }),
    load: async () => __bindPluginModule({ activate: async () => ({}) }),
  });
  await runtime.reconcile(enabled);
  const errors = runtime.list().filter((entry) => entry.state !== "active");
  if (errors.length)
    throw new Error(
      JSON.stringify(
        errors.map((entry) => ({
          id: entry.manifest.id,
          state: entry.state,
          error: entry.error,
        })),
      ),
    );
  const handle = (alias: string) =>
    currentServiceHandle(() =>
      runtime.serviceHandle("test.connectors-consumer", alias),
    );
  const handles = {
    catalog: handle("catalog"),
    operations: handle("operations"),
    oauth: handle("oauth"),
    configurations: handle("configurations"),
  };
  const selectedTools = () =>
    runtime.selectService("test.connectors-consumer", "tools", {
      provider: "yomni.connectors",
      service: "yomni.connectors.tools",
    });
  let tools = await selectedTools();
  const manager = options.manager
    ? new AgentToolsClient({
        catalog: handle("toolCatalog"),
        execution: handle("toolExecution"),
        management: handle("toolManagement"),
      })
    : undefined;
  return {
    runtime,
    enabled,
    manager,
    get tools() {
      return tools;
    },
    client: new ConnectorsClient(handles),
    mcp: new McpClient(handles),
    close: () => runtime.close(),
    restart: async () => {
      enabled.delete("yomni.connectors");
      await runtime.reconcile(enabled);
      enabled.add("yomni.connectors");
      await runtime.reconcile(enabled);
      tools = await selectedTools();
    },
  };
}
