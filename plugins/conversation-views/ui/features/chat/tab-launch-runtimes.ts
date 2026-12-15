import type {
  AgentLaunchCatalogItem,
  ModelProfile,
  ModelSelection,
} from "@yomni/contracts";
import {
  harnessDefaultEffort,
  harnessEfforts,
  modelHarnesses,
  modelLifecycleForSelection,
} from "@yomni/model-catalog";
import { reconcileModel } from "../../app/useGlobalModel";

interface LaunchRuntime {
  id: string;
  name: string;
  harness?: string;
  profiles: ModelProfile[];
}

export const yomniChatHarness = "yomni.default-agent.runtime";
export const piChatHarness = "yomni.pi-agent.runtime";

export function tabTerminalSelection(
  agent: Pick<
    AgentLaunchCatalogItem,
    "terminalHarnessId" | "terminalModelAdapterId"
  > | undefined,
  profiles: readonly ModelProfile[],
  selection?: ModelSelection,
): ModelSelection | undefined {
  if (!agent || !selection) return undefined;
  const profile = profiles.find(
    ({ id, models }) =>
      id === selection.profileId && models.includes(selection.model),
  );
  if (!profile) return undefined;
  if (selection.harness) {
    return selection.harness === agent.terminalHarnessId &&
      modelHarnesses(profile, selection.model).some(
        ({ id }) => id === selection.harness,
      )
      ? selection
      : undefined;
  }
  return agent.terminalModelAdapterId &&
    profile.connection?.kind === "agent" &&
    profile.connection.adapterId === agent.terminalModelAdapterId
    ? selection
    : undefined;
}

export function conversationTerminalHandoff(
  agents: readonly Pick<AgentLaunchCatalogItem, "id" | "enabled" | "terminalHandoff" | "terminalModelAdapterId" | "terminalHarnessId">[],
  profiles: readonly ModelProfile[],
  savedModel: ModelSelection | undefined,
  composerModel: ModelSelection,
) {
  for (const selection of [savedModel, composerModel]) {
    if (!selection) continue;
    const agent = agents.find((item) =>
      item.enabled && item.terminalHandoff &&
      (!item.terminalModelAdapterId || !selection.harness) &&
      tabTerminalSelection(item, profiles, selection));
    if (agent) return { agent, selection };
  }
}

export function tabLaunchRuntimes(
  profiles: readonly ModelProfile[],
): LaunchRuntime[] {
  const runtimes = new Map<string, LaunchRuntime>();
  for (const profile of profiles) {
    const options = new Map<
      string,
      { runtime: LaunchRuntime; models: string[] }
    >();
    const add = (runtime: LaunchRuntime, model: string) => {
      if (
        modelLifecycleForSelection(profile, model, runtime.harness)?.state ===
        "retired"
      )
        return;
      const entry = options.get(runtime.id) ?? { runtime, models: [] };
      entry.models.push(model);
      options.set(runtime.id, entry);
    };
    for (const model of profile.models) {
      if (profile.connection?.kind === "agent") {
        add(
          {
            id: `agent:${profile.connection.adapterId}`,
            name: profile.connection.adapterName ?? profile.name,
            profiles: [],
          },
          model,
        );
        continue;
      }
      const routes = modelHarnesses(profile, model);
      for (const route of routes)
        add(
          { id: route.id, name: route.name, harness: route.id, profiles: [] },
          model,
        );
      if (!routes.length)
        add({ id: "default", name: "Yomni", profiles: [] }, model);
    }
    for (const { runtime, models } of options.values()) {
      const group = runtimes.get(runtime.id) ?? runtime;
      group.profiles.push({
        ...profile,
        models,
        harnesses:
          profile.harnesses?.filter(({ id }) => id === group.harness) ?? [],
      });
      runtimes.set(group.id, group);
    }
  }
  return [...runtimes.values()].sort(
    (a, b) => Number(b.name === "Yomni") - Number(a.name === "Yomni"),
  );
}

export function tabChatOptions(
  agent: Pick<
    AgentLaunchCatalogItem,
    "id" | "chatHarnessId" | "chatReady" | "adapterId"
  >,
  runtimes: readonly LaunchRuntime[],
  preferred: ModelSelection,
) {
  const direct = runtimes.find(({ id }) => id === agent.chatHarnessId);
  const native = agent.chatReady
    ? runtimes.find(({ id }) => id === `agent:${agent.adapterId}`)
    : undefined;
  const connectionId = agent.id.startsWith("connection:")
    ? agent.id.slice("connection:".length)
    : undefined;
  const scopedNative =
    native && connectionId
      ? {
          ...native,
          profiles: native.profiles.filter(({ id }) => id === connectionId),
        }
      : native;
  return chatOptions([direct, scopedNative], preferred);
}

export function tabStandaloneChatOptions(
  harness: string,
  runtimes: readonly LaunchRuntime[],
  preferred: ModelSelection,
) {
  return chatOptions(
    runtimes.filter(
      ({ id }) =>
        id === harness || (harness === yomniChatHarness && id === "default"),
    ),
    preferred,
  );
}

function chatOptions(
  choices: readonly (LaunchRuntime | undefined)[],
  preferred: ModelSelection,
) {
  const candidates = choices.filter(
    (runtime): runtime is LaunchRuntime => !!runtime?.profiles.length,
  );
  const runtime =
    candidates.find(({ profiles }) =>
      profiles.some(
        ({ id, models }) =>
          id === preferred.profileId && models.includes(preferred.model),
      ),
    ) ??
    candidates.find(({ profiles }) =>
      profiles.some(({ id }) => id === preferred.profileId),
    ) ??
    candidates[0];
  return {
    chatProfiles: candidates.flatMap(({ profiles }) => profiles),
    initialModel: runtime && tabRuntimeDefault(runtime, preferred),
  };
}

function tabRuntimeDefault(
  runtime: LaunchRuntime,
  preferred: ModelSelection,
): ModelSelection {
  const selection = reconcileModel(preferred, runtime.profiles);
  const profile = runtime.profiles.find(
    ({ id }) => id === selection.profileId,
  )!;
  if (profile.connection?.kind === "agent") return selection;
  const sameRoute =
    preferred.profileId === selection.profileId &&
    preferred.model === selection.model &&
    preferred.harness === runtime.harness;
  const efforts = harnessEfforts(profile, selection.model, runtime.harness);
  return {
    ...(sameRoute
      ? selection
      : { profileId: selection.profileId, model: selection.model }),
    harness: runtime.harness,
    reasoningEffort:
      sameRoute && efforts.includes(preferred.reasoningEffort)
        ? preferred.reasoningEffort
        : harnessDefaultEffort(profile, selection.model, runtime.harness),
  };
}
