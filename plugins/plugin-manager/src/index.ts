import type { PluginModule, PluginSlotContribution } from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { pluginCreator } from "./plugin-creator";
export const activate: PluginModule["activate"] = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, {
      ...(await pluginCreator(host)),
      slotContributions: manifest.declarations.consumes
        .slots as PluginSlotContribution[],
    }),
  );
