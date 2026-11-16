import type { PluginModule, PluginSlotContribution } from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
export const activate: PluginModule["activate"] = async () => ({
  slotContributions: manifest.declarations.consumes
    .slots as PluginSlotContribution[],
});
