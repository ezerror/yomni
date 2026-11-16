import type { PluginSource } from "@yomni/plugin-host";
import {
  AGENT_TOOLS_CATALOG_CONTRACT,
  AGENT_TOOLS_MANAGEMENT_CONTRACT,
  AGENT_TOOLS_APPROVALS_CONTRACT,
} from "@yomni/contracts/agent-tools";

export const DESKTOP_TOOLS_OWNER = "yomni.desktop-tools-client";
/** Transitional workbench consumer; all tool policy and state belong to its public provider. */
export const desktopToolsSource: PluginSource = {
  manifest: {
    apiVersion: 1,
    id: DESKTOP_TOOLS_OWNER,
    name: "Desktop tools client",
    version: "1.0.0",
    main: "embedded",
    permissions: [
      "yomni.agent-tools.read",
      "yomni.agent-tools.execute",
      "yomni.agent-tools.manage",
    ],
    declarations: {},
    consumes: {
      catalog: { ...AGENT_TOOLS_CATALOG_CONTRACT, autoBind: true },
      management: { ...AGENT_TOOLS_MANAGEMENT_CONTRACT, autoBind: true },
      approvals: { ...AGENT_TOOLS_APPROVALS_CONTRACT, autoBind: true },
    },
  },
  load: async () => ({ activate: async () => ({}) }),
};
