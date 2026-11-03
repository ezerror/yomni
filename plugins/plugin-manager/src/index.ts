import type { PluginModule, PluginSlotContribution } from "@anypal/contracts";
import manifest from "../pal-manifest.json";
export const activate: PluginModule["activate"] = async () => ({
  slotContributions: manifest.declarations.consumes
    .slots as PluginSlotContribution[],
});
