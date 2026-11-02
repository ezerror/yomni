import { agentSupportContributions } from "@anypal/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@anypal/plugin-sdk/tool-provider";
import type { PluginContext } from "@anypal/contracts/plugin";
import { BackgroundModelsClient } from "@anypal/plugin-sdk/background-models";

import { join } from "node:path";
import type { PluginModule } from "@anypal/contracts";
import { AssistantService } from "./assistant-service";
import { AssistantMemoryService } from "./assistant-memory-service";
import { completeMemoryModel } from "./memory-model";
import { createAssistantPorts } from "./ports";
import { assistantContributions } from "./provider";
import { assistantUi } from "./ui";

type DomainPluginContext = PluginContext;
let active: AssistantService | undefined;
const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    if (!host.storagePath || !host.resourcePath)
      throw new Error(
        "Assistant storage is unavailable. Restart PAL and try again.",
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
    const memory = new AssistantMemoryService(join(directory, "memory"), {
      runtimeDirectory: join(host.resourcePath, "runtime"),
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
    service = new AssistantService(
      directory,
      createAssistantPorts(host),
      memory,
    );
    active = service;
    try {
      await service.initialize();
      const stop = service.onChanged(() => host.invalidateUi?.());
      host.lifetime.defer(stop);
      host.lifetime.finalize(() => service.dispose());
      return await assistantContributions(
        host,
        () => service,
        {
          conversation: (id) => service.conversation(id),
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
            )) as import("@anypal/contracts").ConversationExecutorResolutionResult;
          },
        },
        assistantUi(host, () => service),
      );
    } catch (error) {
      await service.dispose();
      active = undefined;
      throw error;
    }
  };
export const deactivate: NonNullable<
  PluginModule<DomainPluginContext>["deactivate"]
> = async () => {
  const previous = active;
  active = undefined;
  await previous?.dispose();
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
