import type {
  PluginModule,
  PluginKindDefinition,
  PluginSlotContribution,
} from "@anypal/contracts";
import manifest from "../pal-manifest.json";
export const activate: PluginModule["activate"] = async () => ({
  kinds: manifest.declarations.provides.kinds as PluginKindDefinition[],
  slots: manifest.declarations.provides.slots,
  slotContributions: manifest.declarations.consumes
    .slots as PluginSlotContribution[],
});
