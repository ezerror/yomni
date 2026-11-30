import type {
  ModelLifecycle,
  ModelProfile,
  ModelProtocol,
} from "@yomni/contracts/model-profiles";

const anthropic = {
  origin: "https://api.anthropic.com",
  protocol: "anthropic-messages",
  sourceUrl:
    "https://platform.claude.com/docs/en/about-claude/model-deprecations",
} as const;
const notices = [
  {
    ...anthropic,
    models: ["claude-sonnet-4-5", "claude-sonnet-4-5-20250929"],
    retirementDate: "2026-11-30",
    replacementModel: "claude-sonnet-5-5",
    confirmed: false,
  },
  {
    ...anthropic,
    models: ["claude-opus-4-5", "claude-opus-4-5-20251101"],
    retirementDate: "2027-01-22",
    replacementModel: "claude-opus-5-5",
    confirmed: false,
  },
  {
    ...anthropic,
    models: ["claude-sonnet-4-20250514"],
    retirementDate: "2026-06-15",
    replacementModel: "claude-sonnet-5-5",
    confirmed: true,
  },
  ...(["openai-chat", "openai-responses"] as const).map((protocol) => ({
    origin: "https://api.openai.com",
    protocol,
    models: ["gpt-5-mini", "gpt-5-mini-2025-08-07"],
    retirementDate: "2026-12-11",
    replacementModel: "gpt-6.1-terra",
    sourceUrl: "https://developers.openai.com/api/docs/deprecations",
    confirmed: false,
  })),
] satisfies readonly {
  origin: string;
  protocol: ModelProtocol;
  models: readonly string[];
  retirementDate: string;
  replacementModel: string;
  sourceUrl: string;
  confirmed: boolean;
}[];

/** Match the configured equivalent official endpoint, including its exact protocol and model. */
export function modelLifecycleForEndpoint(
  protocol: ModelProtocol,
  baseUrl: string,
  model: string,
  date = new Date(),
): ModelLifecycle | undefined {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return undefined;
  }
  if (url.username || url.password || url.search || url.hash) return undefined;
  const path = url.pathname.replace(/\/+$/, "");
  const officialPath =
    protocol === "anthropic-messages"
      ? ["", "/v1", "/v1/messages"].includes(path)
      : [
          "/v1",
          `/v1/${protocol === "openai-chat" ? "chat/completions" : "responses"}`,
        ].includes(path);
  if (!officialPath) return undefined;
  const notice = notices.find(
    (item) =>
      item.origin === url.origin &&
      item.protocol === protocol &&
      item.models.includes(model),
  );
  if (!notice) return undefined;
  const due = date.toISOString().slice(0, 10) >= notice.retirementDate;
  return {
    state: !due
      ? "deprecated"
      : notice.confirmed
        ? "retired"
        : "retirement-due",
    retirementDate: notice.retirementDate,
    replacementModel: notice.replacementModel,
    sourceUrl: notice.sourceUrl,
  };
}

export function withModelLifecycle(profile: ModelProfile): ModelProfile {
  if (profile.connection && profile.connection.kind !== "api") return profile;
  const facts: Record<string, ModelLifecycle> = {};
  for (const model of new Set([
    profile.defaultModel,
    ...profile.models,
    ...(profile.availableModels ?? []),
  ])) {
    const lifecycle = modelLifecycleForEndpoint(
      profile.protocol,
      profile.baseUrl,
      model,
    );
    if (lifecycle) facts[model] = lifecycle;
  }
  return Object.keys(facts).length
    ? { ...profile, modelLifecycle: facts }
    : profile;
}

/** Worker transports can send a per-protocol wire model on the same connection origin. */
export function modelLifecycleForSelection(
  profile: ModelProfile,
  model: string,
  harnessId?: string,
) {
  if (profile.connection && profile.connection.kind !== "api") return undefined;
  const protocol = profile.harnesses?.find(
    (harness) => harness.id === harnessId,
  )?.protocol;
  const alternate =
    protocol && protocol !== profile.protocol
      ? profile.modelConfigurations?.[model]?.protocolEndpoints?.[protocol]
      : undefined;
  if (alternate && protocol)
    return modelLifecycleForEndpoint(
      protocol,
      alternate.baseUrl,
      alternate.model || model,
    );
  return modelLifecycleForEndpoint(profile.protocol, profile.baseUrl, model);
}

export function assertModelEndpointAvailable(
  protocol: ModelProtocol,
  baseUrl: string,
  model: string,
) {
  if (modelLifecycleForEndpoint(protocol, baseUrl, model)?.state === "retired")
    throw new Error("MODEL_CONNECTION_RETIRED");
}
