import type { PluginService } from "@yomni/contracts/plugin";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import type { WorkflowService } from "./service";

export const WORKFLOW_AUTOMATION_OVERVIEW =
  "yomni.workflow.automations.overview";
const READ_AUTOMATIONS = "yomni.workflow.automations.read";

export function workflowAutomationOverviewService(
  workflow: Pick<WorkflowService, "automationOverview">,
): PluginService {
  return {
    contract: WORKFLOW_AUTOMATION_OVERVIEW,
    apiVersion: 1,
    methods: {
      list: {
        requiredPermissions: [READ_AUTOMATIONS],
        async call(input, context) {
          assertServiceCallPermissions(context, [READ_AUTOMATIONS], {
            readOnly: true,
          });
          if (
            !input ||
            typeof input !== "object" ||
            Array.isArray(input) ||
            Object.keys(input).length
          )
            throw new Error(
              "Use the bound project to list workflow automations",
            );
          if (!context.projectId || context.sessionId) return [];
          return workflow.automationOverview(context.projectId, context.signal);
        },
      },
    },
  };
}
