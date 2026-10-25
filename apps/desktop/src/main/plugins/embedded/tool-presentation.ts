import type { PluginSource } from "@anypal/plugin-host";
import type { PluginSlotDefinition } from "@anypal/contracts";

const slots: readonly PluginSlotDefinition[] = ["approval", "result"].map(
  (phase) => ({
    id: `pal.app-tools.ui.tool.${phase}`,
    version: 1,
    kind: { id: "pal.ui.tool.presentation", version: 1 },
  }),
);

/** The built-in tool view owns its slots through the ordinary plugin lifecycle. */
export const toolPresentationSource: PluginSource = {
  manifest: {
    apiVersion: 1,
    id: "pal.app-tools",
    name: "Tool presentation",
    version: "1.0.0",
    main: "embedded",
    category: "system",
    activationScope: "global",
    permissions: [],
    contributions: ["slots"],
    declarations: { provides: { slots } },
  },
  async load() {
    return {
      async activate() {
        return { slots };
      },
    };
  },
};
