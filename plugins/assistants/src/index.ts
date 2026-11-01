import type { PluginContext } from "@anypal/contracts/plugin";
import type { WorkspacePluginCapabilities } from "@anypal/plugin-sdk/workspace";
import type { AgentPluginCapabilities } from "@anypal/plugin-sdk/agent";

import { join } from "node:path";
import type { PluginModule } from "@anypal/contracts";
import { AssistantService } from "./assistant-service";
import { AssistantMemoryService } from "./assistant-memory-service";
import { completeMemoryModel } from "./memory-model";
import { createAssistantPorts } from "./ports";
import { assistantContributions } from "./provider";
import { assistantUi } from "./ui";

type DomainPluginContext = PluginContext &
  WorkspacePluginCapabilities &
  AgentPluginCapabilities;
let active: AssistantService | undefined;
export const activate: PluginModule<DomainPluginContext>["activate"] = async (
  host,
) => {
  if (!host.userDataPath || !host.resourcePath)
    throw new Error(
      "Assistant storage is unavailable. Restart PAL and try again.",
    );
  // This provider retains its own existing data and executor identity across packaging changes.
  const directory = join(host.userDataPath, "data", "assistants");
  let service!: AssistantService;
  const memory = new AssistantMemoryService(join(directory, "memory"), {
    runtimeDirectory: join(host.resourcePath, "runtime"),
    workspace: (id) => service.get(id).workspacePath,
    model: (id, request, settings, signal) =>
      completeMemoryModel(
        host.models,
        service.get(id).selection,
        request,
        settings,
        signal,
      ),
  });
  service = new AssistantService(
    directory,
    createAssistantPorts(host, () => service),
    memory,
  );
  active = service;
  try {
    await service.initialize();
    const stop = service.onChanged(() => host.invalidateUi?.());
    host.signal.addEventListener(
      "abort",
      () => {
        stop();
        void service.dispose();
      },
      { once: true },
    );
    return await assistantContributions(
      host,
      () => service,
      {
        conversation: (id) => service.conversation(id),
        resolve: async (reference, context) => {
          const projectId = context.projectId || "independent";
          return (await host.services!.executors!.call(
            "resolve",
            { reference, projectId },
            {
              projectId,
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
