import type { ToolDefinition } from "./plugins";

export type ToolLoadingMode = "off" | "resident" | "on-demand";
/** User-selected native tools; discovery and result-reading infrastructure is additional. */
export const MAX_RESIDENT_TOOLS = 32;

export interface ToolCatalogEntry {
  /** Host discovery infrastructure has metadata but no user loading switch. */
  readonly managed?: boolean;
  readonly owner: string;
  readonly enabled: boolean;
  readonly loadingMode?: ToolLoadingMode;
  readonly loadingOverride?: ToolLoadingMode | null;
  readonly source?: "default" | "global" | "project" | "overlay";
  readonly override?: boolean | null;
  readonly definition: ToolDefinition;
}
export interface ToolSettingsSnapshot {
  readonly residentCount?: number;
  readonly residentLimit?: number;
  readonly disabledOwners: readonly string[];
  readonly disabledTools: readonly string[];
  readonly tools: readonly ToolCatalogEntry[];
}
