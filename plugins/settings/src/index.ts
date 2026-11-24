import type {
  PluginModule,
  PluginKindDefinition,
  PluginSlotContribution,
  PluginSlotDefinition,
} from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
export const activate: PluginModule["activate"] = async () => ({
  kinds: manifest.declarations.provides.kinds as PluginKindDefinition[],
  slots: manifest.declarations.provides.slots as PluginSlotDefinition[],
  slotContributions: manifest.declarations.consumes
    .slots as PluginSlotContribution[],
});
