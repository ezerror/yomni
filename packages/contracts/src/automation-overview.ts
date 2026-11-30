/** Read-only summary produced by the plugin that owns the automation. */
export interface AutomationOverviewEntry {
  readonly id: string;
  readonly title: string;
  /** Omitted for an independent workspace. */
  readonly projectId?: string;
  readonly trigger:
    | { readonly kind: "schedule" }
    | {
        readonly kind: "mcp-event";
        readonly event: string;
        readonly source?: string;
      };
  readonly target:
    | {
        readonly kind: "conversation";
        readonly sessionId: string;
        readonly title?: string;
      }
    | { readonly kind: "new-conversation" }
    | { readonly kind: "workflow-run" };
  readonly latest?: {
    readonly status:
      | "succeeded"
      | "failed"
      | "cancelled"
      | "interrupted"
      | "needs-review"
      | "skipped"
      | "running"
      | "queued";
    readonly at: string;
  };
  readonly next:
    | { readonly kind: "scheduled"; readonly at: string }
    | { readonly kind: "on-event" }
    | { readonly kind: "none" };
  readonly state: "active" | "paused" | "completed" | "unavailable";
  /** Existing management renderer and its resource, in the entry's project scope. */
  readonly manage: {
    readonly owner: string;
    readonly workbenchId: string;
    readonly resource: string;
  };
}
