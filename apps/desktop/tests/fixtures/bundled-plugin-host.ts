import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { AgentSupportClient } from "@yomni/plugin-sdk/agent-support";
import type { PluginContext } from "@yomni/contracts/plugin";
import { runProtocolSource } from "./run-protocol";
import { builtSource } from "../../../../tools/test-fixtures/run-owner";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { PluginRuntime } from "@yomni/plugin-host";
import type { ToolContext } from "@yomni/contracts";
import { ProjectClient } from "../../../../tools/test-fixtures/project-client";
import { projectOwnerSources } from "./project-owner";
import {
  WorkspaceResourceClient,
  WORKSPACE_RESOURCES_CONTRACT,
} from "@yomni/plugin-sdk/workspace-resources";
import type { ConversationService } from "../../src/main/services/conversation-service";
import {
  conversationOwnerSources,
  connectConversationClient,
} from "./conversation-bridge";
import { localPluginSource } from "../../src/main/plugins/local-plugin-source";
import { appShellSource } from "../../../../tools/test-fixtures/project-workspace-consumer";
import { localData } from "../../src/main/plugins/local-data";

/** Real domain providers around an isolated runtime; no model or OS UI is invoked. */
export async function bundledPluginHost(root: string) {
  const projects = new ProjectClient();
  const conversations = new Proxy({} as ConversationService, {
    get(_target, method) {
      const client = connectConversationClient(runtime);
      const value = client[method as keyof ConversationService];
      return typeof value === "function" ? value.bind(client) : value;
    },
  });
  const unavailable = async (): Promise<never> => {
    throw new Error("This activation fixture has no live run or OS window");
  };
  const runtime: PluginRuntime = new PluginRuntime(
    [
      {
        context: (entry) => ({
          localData: localData(
            entry.source.manifest.id,
            () => runtime.available(entry.source.manifest.id),
            () => false,
            (permission) =>
              entry.source.manifest.permissions.includes(permission),
          ),
        }),
      },
    ],
    () => true,
    async (id) => {
      const directory = join(root, "storage", id);
      await mkdir(directory, { recursive: true });
      return directory;
    },
  );
  let observer!: PluginContext;
  const providers = [
    await localPluginSource(
      join(
        process.env.YOMNI_PLUGINS_DIR ??
          process.env.YOMNI_PLUGINS_DIR ??
          "../../plugins",
        "agent-tools",
      ),
    ),
    await localPluginSource(
      join(
        process.env.YOMNI_PLUGINS_DIR ??
          process.env.YOMNI_PLUGINS_DIR ??
          "../../plugins",
        "agent-support",
      ),
    ),
    {
      manifest: {
        id: "example.platform-observer",
        name: "Platform projection consumer",
        version: "1",
        apiVersion: 1 as const,
        main: "test",
        permissions: [
          "yomni.agent-tools.read",
          "yomni.agent-tools.execute",
          "yomni.agent-support.read",
        ],
        declarations: {},
        consumes: {
          tools: {
            contract: "yomni.agent-tools.catalog",
            apiVersion: 1,
            autoBind: true,
          },
          execution: {
            contract: "yomni.agent-tools.execution",
            apiVersion: 1,
            transport: "reference" as const,
            autoBind: true,
          },
          prompts: {
            contract: "yomni.agent-support.prompts",
            apiVersion: 1,
            autoBind: true,
          },
        },
      },
      load: async () => ({
        activate: async (host: PluginContext) => {
          observer = host;
          return {};
        },
      }),
    },
    runProtocolSource(
      {
        start: unavailable,
        list: async () => [],
        cancel: async () => false,
        isSessionBusy: async () => false,
        deleteSession: unavailable,
        deleteMessageTurn: unavailable,
      },
      true,
    ),
    ...(await projectOwnerSources()),
    ...(await conversationOwnerSources({ history: true })),
    {
      manifest: {
        id: "example.project-projection",
        name: "Project projection",
        apiVersion: 1 as const,
        version: "1.0.0",
        main: "fixture.js",
        permissions: ["yomni.app-projects.read", "yomni.app-projects.write"],
        declarations: {},
        consumes: {
          catalog: {
            contract: "yomni.projects.catalog",
            apiVersion: 1,
            autoBind: true,
          },
          operations: {
            contract: "yomni.projects.operations",
            apiVersion: 1,
            autoBind: true,
          },
        },
      },
      load: async () => ({
        activate: async (context: import("@yomni/contracts").PluginContext) => {
          await projects.connect(
            context.services!.catalog!,
            context.services!.operations!,
          );
          context.lifetime.defer(() => projects.close());
        },
      }),
    },
    await localPluginSource(
      join(
        process.env.YOMNI_PLUGINS_DIR ??
          process.env.YOMNI_PLUGINS_DIR ??
          "../../plugins",
        "conversation-views",
      ),
    ),
    await localPluginSource(
      join(
        process.env.YOMNI_PLUGINS_DIR ??
          process.env.YOMNI_PLUGINS_DIR ??
          "../../plugins",
        "conversation-workspaces",
      ),
    ),
    await localPluginSource(
      join(
        process.env.YOMNI_PLUGINS_DIR ??
          process.env.YOMNI_PLUGINS_DIR ??
          "../../plugins",
        "executors",
      ),
    ),
    await builtSource("workbench"),
    appShellSource(() => {}),
  ];
  for (const source of providers) runtime.add(source);
  return {
    runtime,
    tools: () =>
      new AgentToolsClient({
        catalog: observer.services!.tools!,
        execution: observer.services!.execution!,
      }),
    support: () =>
      new AgentSupportClient({ prompts: observer.services!.prompts! }),
    providerIds: providers.map((source) => source.manifest.id),
  };
}
