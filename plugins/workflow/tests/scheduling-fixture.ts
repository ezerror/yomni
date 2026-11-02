import type { WorkflowScheduling } from "../src/scheduling";

/** Explicit local scheduling protocol double for the workflow algorithm tests. */
export function schedulingFixture(host: unknown): WorkflowScheduling {
  return (host as { scheduling?: WorkflowScheduling }).scheduling ?? {};
}
