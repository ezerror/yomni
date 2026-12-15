import type { AgentRpc } from "../transport/stdio-rpc";
export interface AcpHandshake {
  protocolVersion: number;
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean };
    mcpCapabilities?: { http?: boolean; sse?: boolean };
    sessionCapabilities?: { resume?: object };
  };
}
export interface AcpSession {
  sessionId: string;
  configOptions?: Array<{
    id: string;
    category?: string;
    type: string;
    currentValue?: string;
    options?: Array<
      | { value: string; name: string }
      | { group: string; options: Array<{ value: string; name: string }> }
    >;
  }>;
  models?: { availableModels: Array<{ modelId: string; name: string }> };
}
export function acpModels(session: AcpSession) {
  const config = session.configOptions?.find(
    (option) => option.category === "model" && option.type === "select",
  );
  if (config)
    return (config.options ?? [])
      .flatMap((option) => ("group" in option ? option.options : [option]))
      .map((option) => ({
        id: option.value,
        name: option.name,
        reasoningEfforts: [],
      }));
  return (session.models?.availableModels ?? []).map((model) => ({
    id: model.modelId,
    name: model.name,
    reasoningEfforts: [],
  }));
}
export async function selectAcpModel(
  rpc: AgentRpc,
  session: AcpSession,
  model: string,
) {
  const config = session.configOptions?.find(
    (option) => option.category === "model" && option.type === "select",
  );
  if (config) {
    const result = await rpc.request<Partial<AcpSession>>(
      "session/set_config_option",
      {
        sessionId: session.sessionId,
        configId: config.id,
        value: model,
      },
    );
    return { ...session, ...result };
  } else {
    const result = await rpc.request<Partial<AcpSession>>("session/set_model", {
      sessionId: session.sessionId,
      modelId: model,
    });
    return { ...session, ...result };
  }
}
export function acpReasoningOptions(session: AcpSession) {
  const config = session.configOptions?.find(
    (option) => option.type === "select" && option.category === "thought_level",
  );
  return (config?.options ?? [])
    .flatMap((option) => ("group" in option ? option.options : [option]))
    .map((option) => ({
      id: option.value,
      label: option.name,
      ...(config?.currentValue === option.value ? { isDefault: true } : {}),
    }));
}
export async function selectAcpReasoning(
  rpc: AgentRpc,
  session: AcpSession,
  reasoning: string | undefined,
) {
  if (!reasoning) return;
  const config = session.configOptions?.find(
    (option) => option.type === "select" && option.category === "thought_level",
  );
  if (
    !config ||
    !acpReasoningOptions(session).some((option) => option.id === reasoning)
  )
    throw new Error(
      "Selected thinking level is not supported by this CLI model; refresh its options",
    );
  await rpc.request("session/set_config_option", {
    sessionId: session.sessionId,
    configId: config.id,
    value: reasoning,
  });
}
export async function initializeAcp(
  rpc: AgentRpc,
  clientActions = false,
): Promise<AcpHandshake> {
  const result = await rpc.request<AcpHandshake>("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "yomni", version: "0.1.0" },
    clientCapabilities: {
      fs: { readTextFile: clientActions, writeTextFile: clientActions },
      terminal: clientActions,
    },
  });
  if (result.protocolVersion !== 1)
    throw new Error("Unsupported ACP protocol version");
  return result;
}
