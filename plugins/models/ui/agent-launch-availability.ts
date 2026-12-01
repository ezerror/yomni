import type { ModelProfile } from "@yomni/contracts";
import type {
  AgentLaunchCatalog,
  AgentLaunchCatalogItem,
} from "@yomni/contracts/model-cli";
import {
  modelHarnesses,
  modelLifecycleForSelection,
} from "@yomni/model-catalog";

/** Combine launch capabilities with the profiles that can actually use them. */
export function projectLaunchAvailability(
  catalog: AgentLaunchCatalog,
  profiles: readonly ModelProfile[],
): AgentLaunchCatalog {
  const availableHarnesses = new Set<string>();
  for (const profile of profiles) {
    if (
      !profile.enabled ||
      profile.purpose === "embedding" ||
      profile.connection?.kind === "agent"
    )
      continue;
    for (const model of profile.models) {
      for (const route of modelHarnesses(profile, model)) {
        if (
          modelLifecycleForSelection(profile, model, route.id)?.state !==
          "retired"
        )
          availableHarnesses.add(route.id);
      }
    }
  }

  const { preferences } = catalog;
  const agents = catalog.agents.map<AgentLaunchCatalogItem>((agent) => {
    const addsChat =
      !agent.surfaces.includes("chat") &&
      !!agent.chatHarnessId &&
      availableHarnesses.has(agent.chatHarnessId);
    const terminalReady =
      (agent.terminalDefaultReady ?? agent.terminalReady) ||
      (!!agent.terminalHarnessId &&
        availableHarnesses.has(agent.terminalHarnessId));
    if (!addsChat && terminalReady === agent.terminalReady)
      return agent;
    const preferred =
      preferences.overrides[agent.id]?.surface ?? preferences.defaultSurface;
    const chatReady = agent.chatReady || addsChat;
    const surface =
      terminalReady && (preferred === "terminal" || !chatReady)
        ? "terminal"
        : chatReady
          ? "chat"
          : agent.surface;
    return {
      ...agent,
      surfaces: addsChat ? ["chat", ...agent.surfaces] : agent.surfaces,
      surface,
      chatReady,
      terminalReady,
    };
  });
  const ready = agents.filter(
    (agent) =>
      agent.enabled &&
      (agent.surface === "chat" ? agent.chatReady : agent.terminalReady),
  );
  return {
    ...catalog,
    agents,
    effectiveDefaultAgentId:
      ready.find(({ id }) => id === preferences.defaultAgentId)?.id ??
      ready[0]?.id ??
      null,
  };
}
