import type { PluginSource } from "@anypal/plugin-host";
import { WORKSPACE_LEASES_CONTRACT, WORKSPACE_RESOURCES_CONTRACT } from "@anypal/contracts";

export const EXECUTION_RESOURCES_OWNER = "pal.app-execution-resources";

/** Transitional run consumer; workspace use is independent of the project UI's lifetime. */
export const executionResourcesSource: PluginSource = {
  manifest: {
    id: EXECUTION_RESOURCES_OWNER,
    name: "Execution workspace resources",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    permissions: ["pal.workspace-resources.manage", "pal.workspace-resources.use"],
    declarations: {},
    consumes: {
      resources: { ...WORKSPACE_RESOURCES_CONTRACT, autoBind: true },
      leases: { ...WORKSPACE_LEASES_CONTRACT, autoBind: true },
    },
  },
  load: async () => ({ activate: async () => ({}) }),
};
