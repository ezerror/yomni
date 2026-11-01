import { workspaceShellSource } from "../../src/main/plugins/embedded/workspace-modes";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { AgentPluginRuntime, type ToolRegistry } from "@anypal/agent-host";
import type { Conversation, SessionId, ToolContext } from "@anypal/contracts";
import { ProjectClient } from "../../src/main/projects/project-client";
import { projectOwnerSources } from "./project-owner";
import {
  WorkspaceResourceClient,
  WORKSPACE_RESOURCES_CONTRACT,
} from "@anypal/plugin-sdk/workspace-resources";
import { ConversationService } from "../../src/main/services/conversation-service";
import { WorkspaceBindingService } from "../../src/main/services/workspace-binding-service";
import { ExecutorCatalogService } from "../../src/main/services/executor-catalog-service";
import { conversationProviderSource } from "../../src/main/plugins/embedded/conversations";
import { workspaceBindingsSource } from "../../src/main/plugins/embedded/workspace-bindings";
import { executorSource } from "../../src/main/plugins/embedded/executors";
import { appShellSource } from "../../src/main/plugins/embedded/app-shell";
import { localData } from "../../src/main/plugins/local-data";
import { schedulingExtension } from "../../src/main/plugins/scheduling-extension";
import { conversationRunsSource } from "../../src/main/plugins/embedded/conversation-runs";

/** Real domain providers around an isolated runtime; no model or OS UI is invoked. */
export async function bundledPluginHost(root: string, tools: ToolRegistry) {
  const projects = new ProjectClient();
  const stored = new Map<SessionId, Conversation>();
  const conversations = new ConversationService({
    list: async () => [...stored.values()],
    get: async (id) => stored.get(id) ?? null,
    save: async (value) => {
      stored.set(value.id, structuredClone(value));
    },
  });
  const bindings = new WorkspaceBindingService(projects, conversations, {
    resolve: (resource, scope) =>
      new WorkspaceResourceClient(
        runtime.services.hostHandle(
          {
            provider: "pal.workspace-resources",
            service: "pal.workspace-resources.resources",
          },
          WORKSPACE_RESOURCES_CONTRACT,
        ),
      ).resolve(resource, scope),
  });
  conversations.setWorkspaceResourceResolver((...args) =>
    bindings.resolveBinding(...args),
  );
  const unavailable = async (): Promise<never> => {
    throw new Error("This activation fixture has no live run or OS window");
  };
  const runtime: AgentPluginRuntime = new AgentPluginRuntime(
    tools,
    () => true,
    async (id) => {
      const directory = join(root, "storage", id);
      await mkdir(directory, { recursive: true });
      return directory;
    },
    undefined,
    undefined,
    undefined,
    (id, signal) =>
      localData(
        id,
        () => !signal.aborted,
        () => false,
        (permission) =>
          runtime
            .list()
            .some(
              (entry) =>
                entry.manifest.id === id &&
                entry.manifest.permissions.includes(permission),
            ),
      ),
    undefined,
    [
      {
        context: (entry) => ({
          userDataPath: root,
          command: (context: ToolContext) => ({
            execute: (id: string, input: unknown) =>
              runtime.commands.executeBound(
                entry.source.manifest.id,
                id,
                input,
                context,
                {
                  id: entry.source.manifest.id,
                  sessionId: context.sessionId,
                  locale: "en",
                },
                [id],
              ),
          }),
        }),
      },
      schedulingExtension(
        () => true,
        () => new AbortController().signal,
        () => ({
          capture: unavailable,
          start: unavailable,
          inspect: async () => ({ busy: false, outcome: "unknown" as const }),
        }),
      ),
    ],
  );
  const catalog = new ExecutorCatalogService({
    sources: () => [],
    invoke: unavailable,
  });
  const providers = [
    conversationRunsSource({
      conversations,
      attachments: {
        uploadMany: unavailable,
        get: unavailable,
        remove: async () => {},
      },
      runs: () => ({
        start: unavailable,
        list: async () => [],
        cancel: () => false,
        isSessionBusy: () => false,
      }),
      approvals: () => ({ list: () => [], resolve: unavailable }),
      project: (id) => projects.get(id),
      models: async () => [],
      receiptPath: join(root, "run-receipts.json"),
    }),
    ...(await projectOwnerSources()),
    {
      manifest: {
        id: "example.project-projection",
        name: "Project projection",
        apiVersion: 1 as const,
        version: "1.0.0",
        main: "fixture.js",
        permissions: ["pal.app-projects.read", "pal.app-projects.write"],
        declarations: {},
        consumes: {
          catalog: {
            contract: "pal.projects.catalog",
            apiVersion: 1,
            autoBind: true,
          },
          operations: {
            contract: "pal.projects.operations",
            apiVersion: 1,
            autoBind: true,
          },
        },
      },
      load: async () => ({
        activate: async (
          context: import("@anypal/contracts").PluginContext,
        ) => {
          await projects.connect(
            context.services!.catalog!,
            context.services!.operations!,
          );
          context.lifetime.defer(() => projects.close());
        },
      }),
    },
    conversationProviderSource({
      conversations,
      attachments: { clone: unavailable, remove: async () => {} },
      historyIndex: { search: async () => null },
      runs: () => ({
        deleteSession: unavailable,
        deleteMessageTurn: unavailable,
      }),
    }).source,
    workspaceBindingsSource(bindings),
    executorSource(() => catalog),
    workspaceShellSource,
    appShellSource(() => {}),
  ];
  for (const source of providers) runtime.add(source);
  return {
    runtime,
    providerIds: providers.map((source) => source.manifest.id),
  };
}
