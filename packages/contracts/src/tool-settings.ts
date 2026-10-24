import type { ToolDefinition } from "./plugins";

export interface ToolCatalogEntry {
  readonly owner: string;
  readonly enabled: boolean;
  readonly source?: "default" | "global" | "project" | "overlay";
  readonly override?: boolean | null;
  readonly definition: ToolDefinition;
}
export interface ToolSettingsSnapshot {
  readonly disabledOwners: readonly string[];
  readonly disabledTools: readonly string[];
  readonly tools: readonly ToolCatalogEntry[];
}
