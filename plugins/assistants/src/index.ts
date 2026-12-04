import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import type { PluginContext } from "@yomni/contracts/plugin";
import { BackgroundModelsClient } from "@yomni/plugin-sdk/background-models";

import { join } from "node:path";
import { existsSync } from "node:fs";
import type { PluginModule } from "@yomni/contracts";
import { AssistantService } from "./assistant-service";
import { AssistantMemoryService } from "./assistant-memory-service";
import { completeMemoryModel } from "./memory-model";
import { createAssistantPorts } from "./ports";
import { assistantContributions } from "./provider";
import { assistantUi } from "./ui";
import { createGroupChatPorts } from "./group-chat-ports";
import { GroupChatService } from "./group-chat-service";

type DomainPluginContext = PluginContext;
let active: { service: AssistantService; rooms: GroupChatService } | undefined;
const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    if (!host.storagePath || !host.resourcePath)
      throw new Error(
        "Assistant storage is unavailable. Restart Yomni and try again.",
      );
    const directory = host.storagePath;
    let service!: AssistantService;
    const models = new BackgroundModelsClient(
      {
        get catalog() {
          return host.services?.backgroundCatalog;
        },
        get inference() {
          return host.services?.backgroundInference;
        },
      },
      { signal: host.signal },
    );
    const shippedRuntime = join(host.resourcePath, "dist", "runtime");
    const memory = new AssistantMemoryService(join(directory, "memory"), {
      runtimeDirectory: existsSync(shippedRuntime)
        ? shippedRuntime
        : join(host.resourcePath, "runtime"),
      workspace: (id) => service.get(id).workspacePath,
      model: (id, request, settings, signal) =>
        completeMemoryModel(
          models,
          service.get(id).selection,
          request,
          settings,
          signal,
        ),
    });
    const ports = createAssistantPorts(host);
    service = new AssistantService(directory, ports, memory);
    const group = createGroupChatPorts(host, ports, () =>
      service.list().map(({ id, name, avatar }) => ({
        id,
        name,
        ...(avatar ? { avatar } : {}),
      })),
    );
    const rooms = new GroupChatService(directory, group.ports, host.signal);
    active = { service, rooms };
    try {
      await service.initialize();
      await rooms.initialize();
      const stop = service.onChanged(() => host.invalidateUi?.());
      host.lifetime.defer(stop);
      host.lifetime.defer(rooms.onChanged(() => host.invalidateUi?.()));
      host.lifetime.finalize(() => service.dispose());
      host.lifetime.finalize(() => rooms.dispose());
      return await assistantContributions(
        host,
        () => service,
        {
          conversation: (id) => service.conversation(id),
          async groupContext(conversation) {
            if (!conversation.hidden || conversation.projectId)
              return undefined;
            const id = group.forWorkspace(conversation.workspaceBinding?.path);
            return id && (await rooms.list()).some((item) => item.id === id)
              ? `group:${id}`
              : undefined;
          },
          resolve: async (reference, context) => {
            const projectId = context.projectId;
            return (await host.services!.executors!.call(
              "resolve",
              { reference, ...(projectId ? { projectId } : {}) },
              {
                ...(projectId ? { projectId } : {}),
                ...(context.sessionId ? { sessionId: context.sessionId } : {}),
                signal: context.signal,
              },
            )) as import("@yomni/contracts").ConversationExecutorResolutionResult;
          },
        },
        assistantUi(host, () => service, {
          rooms,
          workspaceSession: group.workspaceSession,
        }),
      );
    } catch (error) {
      await Promise.allSettled([rooms.dispose(), service.dispose()]);
      active = undefined;
      throw error;
    }
  };
export const deactivate: NonNullable<
  PluginModule<DomainPluginContext>["deactivate"]
> = async () => {
  const previous = active;
  active = undefined;
  if (previous)
    await Promise.all([previous.rooms.dispose(), previous.service.dispose()]);
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
