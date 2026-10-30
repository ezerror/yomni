import { randomUUID } from "node:crypto";
import { modelEfforts } from "@anypal/model-catalog";
import type {
  AssistantMemorySettings,
  ChatMessage,
  ModelSelection,
  RunId,
  SessionId,
} from "@anypal/contracts";
import type { ModelProfileService } from "./model-profile-service";
import type { MemoryModelRequest } from "./octop-memory-worker";
import { createModelAdapter } from "../model/create-model-adapter";

/** Uses the host's existing model transports, including account connections. */
export async function completeMemoryModel(
  models: ModelProfileService,
  fallback: ModelSelection | undefined,
  request: MemoryModelRequest,
  settings: AssistantMemorySettings,
  signal: AbortSignal,
): Promise<string> {
  let selection = settings.selection ?? fallback;
  if (!selection) {
    const profile = (await models.list()).find(
      (item) =>
        item.enabled &&
        item.purpose !== "embedding" &&
        item.connection?.kind !== "agent",
    );
    if (!profile)
      throw new Error(
        "Configure a model in Settings before extracting memories",
      );
    const model = profile.defaultModel || profile.models[0];
    if (!model) throw new Error("Choose an available memory model");
    selection = {
      profileId: profile.id,
      model,
      reasoningEffort: modelEfforts(profile, model)[0] ?? "default",
    };
  }
  const profile = await models.resolve(selection.profileId);
  if (!profile.enabled || profile.connection?.kind === "agent")
    throw new Error("Choose a model available for memory extraction");
  const efforts = modelEfforts(profile, selection.model);
  if (settings.thinking === "off")
    selection = {
      ...selection,
      reasoningEffort: efforts.includes("none")
        ? "none"
        : (efforts[0] ?? "default"),
    };
  if (settings.thinking === "on")
    selection = {
      ...selection,
      reasoningEffort: efforts.includes("high")
        ? "high"
        : (efforts.at(-1) ?? "default"),
    };
  const sessionId = `memory-${randomUUID()}` as SessionId;
  const runId = randomUUID() as RunId;
  const input = {
    projectId: "independent",
    sessionId,
    selection,
    content: request.prompt,
  };
  const maxOutputTokens = settings.maxTokens || request.max_tokens || 2048;
  const bounded = {
    ...profile,
    modelBudgets: {
      ...profile.modelBudgets,
      [selection.model]: {
        ...profile.modelBudgets?.[selection.model],
        maxOutputTokens,
      },
    },
  };
  const custom = Object.keys(settings.extraBody).length > 0;
  if (
    custom &&
    (profile.protocol !== "openai-chat" ||
      (profile.connection && profile.connection.kind !== "api"))
  )
    throw new Error(
      "Custom memory parameters require an OpenAI-compatible API model",
    );
  const adapter = custom
    ? createModelAdapter(bounded, input, { extraBody: settings.extraBody })
    : models.createAdapter(bounded, input);
  const message = (
    role: ChatMessage["role"],
    content: string,
  ): ChatMessage => ({
    id: randomUUID(),
    role,
    content,
    createdAt: new Date().toISOString(),
  });
  const system = [
    request.system,
    request.response_format === "json"
      ? "Return only valid JSON matching the requested schema."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  let result = "";
  for await (const event of adapter.stream({
    sessionId,
    runId,
    messages: [
      ...(system ? [message("system", system)] : []),
      message("user", request.prompt),
    ],
    tools: [],
    signal,
  })) {
    if (event.type === "text-delta") result += event.text;
  }
  if (!result.trim())
    throw new Error(
      "The memory model returned no content; choose another model and retry",
    );
  return result;
}
