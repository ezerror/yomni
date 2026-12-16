import type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
export interface AcpHandshake {
  protocolVersion: number;
  authMethods?: Array<{ id: string }>;
  _meta?: Record<string, unknown>;
  agentCapabilities?: {
    _meta?: Record<string, unknown>;
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean };
    mcpCapabilities?: { http?: boolean; sse?: boolean };
    sessionCapabilities?: { resume?: object; list?: object; close?: object };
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
  models?: { currentModelId?: string; availableModels: Array<{ modelId: string; name: string }> };
}

type Option = NonNullable<AcpSession["configOptions"]>[number];
type Choice = { value: string; name: string };

function choices(option?: Option): Choice[] {
  const result: Choice[] = [];
  for (const item of option?.options ?? []) {
    if (!item || typeof item !== "object") continue;
    const entries = "group" in item ? item.options : [item];
    if (!Array.isArray(entries)) continue;
    for (const choice of entries)
      if (typeof choice?.value === "string" && typeof choice.name === "string")
        result.push(choice);
  }
  return result;
}

export function modelMenu(session: AcpSession) {
  return session.configOptions?.find(option =>
    option.type === "select" && (option.category === "model" || option.id === "model"));
}

function effortMenu(session: AcpSession) {
  // Some agents publish both an on/off switch and a model-specific scale.
  let best: Option | undefined;
  let count = -1;
  for (const option of session.configOptions ?? []) {
    if (option.type !== "select" || option.category !== "thought_level") continue;
    const size = choices(option).length;
    if (size > count) {
      best = option;
      count = size;
    }
  }
  return best;
}

/** Notifications can precede the response that identifies the new session. */
export class AcpOptionUpdates {
  private readonly pending = new Map<string | undefined, Option[]>();

  receive({ method, params }: RpcMessage) {
    const update = params?.update;
    if (method === "session/update" && update?.sessionUpdate === "config_option_update" &&
        params?._meta?.isReplay !== true && update._meta?.isReplay !== true &&
        Array.isArray(update.configOptions))
      this.pending.set(params?.sessionId, update.configOptions);
  }

  take(session: AcpSession) {
    const configOptions = this.pending.get(session.sessionId) ?? this.pending.get(undefined);
    this.pending.clear();
    return configOptions ? { ...session, configOptions } : session;
  }
}

export function acpModels(session: AcpSession) {
  const config = modelMenu(session);
  if (config)
    return choices(config).map(option => ({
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

function applyResponse(session: AcpSession, result?: Partial<AcpSession> | null) {
  if (result?.sessionId !== undefined && result.sessionId !== session.sessionId)
    throw new Error("The agent returned a different session while changing options.");
  return { ...session, ...result };
}

export function currentAcpModel(session: AcpSession) {
  return modelMenu(session)?.currentValue ?? session.models?.currentModelId;
}

/** A successful void setter can retain the old menu locally. Check only
 * fields the agent actually sent back, including updates during persistence. */
export function checkAcpOptions(
  previous: AcpSession, next: AcpSession,
  expected: { model?: string | undefined; effort?: string | undefined;
    options?: Record<string, string>; mode?: string | undefined },
) {
  const fresh = next.configOptions !== previous.configOptions;
  const changedModel = (fresh ? modelMenu(next)?.currentValue : undefined)
    ?? (next.models !== previous.models ? next.models?.currentModelId : undefined);
  if (expected.model && changedModel && changedModel !== expected.model)
    throw new Error("The CLI changed the selected model. Refresh its options before sending.");
  if (!fresh) return next;
  const effort = effortMenu(next);
  if (expected.effort && effort &&
      ((effort.currentValue && effort.currentValue !== expected.effort) ||
       (effort.options && !choices(effort).some(item => item.value === expected.effort))))
    throw new Error("The CLI changed the selected thinking level. Refresh its options before sending.");
  for (const item of next.configOptions ?? []) {
    if (item.type !== "select" || !item.currentValue) continue;
    if (item.category === "mode" && expected.mode && item.currentValue !== expected.mode)
      throw new Error("The CLI changed the selected approval mode. Check its settings before sending.");
    if (expected.options && Object.hasOwn(expected.options, item.id) && item.currentValue !== expected.options[item.id])
      throw new Error("The CLI changed a selected model option. Refresh its options before sending.");
  }
  return next;
}

export async function selectAcpModel(
  rpc: AgentRpc,
  session: AcpSession,
  model: string,
) {
  const config = modelMenu(session);
  if (!config && !session.models) return session;
  const result = config
    ? await rpc.request<Partial<AcpSession>>("session/set_config_option", {
        sessionId: session.sessionId, configId: config.id, value: model,
      })
    : await rpc.request<Partial<AcpSession>>("session/set_model", {
        sessionId: session.sessionId, modelId: model,
      });
  return applyResponse(session, result);
}

export function acpReasoningOptions(session: AcpSession) {
  const config = effortMenu(session);
  return choices(config).map((option) => ({
    id: option.value,
    label: option.name,
    ...(config?.currentValue === option.value ? { isDefault: true } : {}),
  }));
}

export async function selectAcpReasoning(
  rpc: AgentRpc,
  session: AcpSession,
  reasoning: string | undefined,
  modelUnchanged = false,
) {
  if (!reasoning) return session;
  const config = effortMenu(session);
  if (modelUnchanged && config?.currentValue === reasoning &&
      (!config.options || choices(config).some(item => item.value === reasoning))) return session;
  if (!config || !choices(config).some((option) => option.value === reasoning))
    throw new Error(
      "Selected thinking level is not supported by this CLI model; refresh its options",
    );
  const result = await rpc.request<Partial<AcpSession>>("session/set_config_option", {
    sessionId: session.sessionId,
    configId: config.id,
    value: reasoning,
  });
  return applyResponse(session, result);
}
export async function selectAcpOption(rpc: AgentRpc, session: AcpSession, id: string, value: string) {
  const option = session.configOptions?.find(item => item.type === "select" && item.id === id);
  if (option?.currentValue === value || (!option && value === "false")) return session;
  if (!choices(option).some(choice => choice.value === value))
    throw new Error("The selected model option is unavailable. Refresh the CLI model list.");
  return applyResponse(session, await rpc.request<Partial<AcpSession>>("session/set_config_option", {
    sessionId: session.sessionId, configId: id, value,
  }));
}
export async function selectAcpPermission(
  rpc: AgentRpc, session: AcpSession, updates: AcpOptionUpdates, value: string,
) {
  const option = session.configOptions?.find(o => o.category === "mode" && o.type === "select");
  if (!option || !choices(option).some(item => item.value === value))
    throw new Error("This CLI does not offer the selected approval mode. Update the CLI or choose a supported mode.");
  // Reassert the choice on every open. An empty reply cannot confirm the
  // previous menu even if it happened to show the requested value.
  const response = await rpc.request<Partial<AcpSession>>("session/set_config_option", {
    sessionId: session.sessionId, configId: option.id, value,
  });
  const confirmed = updates.take(applyResponse({ sessionId: session.sessionId }, response));
  if (!confirmed.configOptions?.some(item => item.id === option.id && item.currentValue === value))
    throw new Error("The CLI did not confirm the selected approval mode. Check the CLI settings and retry.");
  return { ...session, ...confirmed };
}
export async function initializeAcp(
  rpc: AgentRpc,
  clientActions = false,
  clientMeta?: Record<string, boolean>,
  forms = false,
): Promise<AcpHandshake> {
  const result = await rpc.request<AcpHandshake>("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "yomni", version: "0.1.0" },
    clientCapabilities: {
      ...(forms && { elicitation: { form: {} } }),
      ...(clientMeta ? { _meta: clientMeta } : {}),
      fs: { readTextFile: clientActions, writeTextFile: clientActions },
      terminal: clientActions,
    },
  });
  if (result.protocolVersion !== 1)
    throw new Error("Unsupported ACP protocol version");
  return result;
}
