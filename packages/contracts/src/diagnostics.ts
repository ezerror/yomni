/** Diagnostic events contain identifiers and numeric positions only, never user text or request payloads. */
export const DIAGNOSTICS_CONTRACT = {
  contract: "yomni.platform.diagnostics",
  apiVersion: 1,
  transport: "clone",
} as const;
export type DiagnosticRange = 1 | 24 | 168;
export interface DiagnosticEvent {
  operation: string;
  level: "info" | "warn" | "error";
  code?: string | undefined;
  frames?: string[] | undefined;
  attempt?: number | undefined;
}
export interface DiagnosticSummary {
  bytes: number;
  files: number;
  days: number;
  maxBytes: number;
  version: string;
  platform: string;
  arch: string;
  verbose: boolean;
  dropped: number;
}
