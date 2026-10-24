/** Static, non-secret settings. Opening this form never activates plugin code. */
export interface PluginConfigField {
  type: "string" | "boolean" | "number" | "enum";
  title: string;
  description?: string;
  locales?: import("./localization").MetadataLocales;
  default: string | boolean | number;
  required?: boolean;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  options?: readonly string[];
}
export type PluginConfigValues = Record<string, string | boolean | number>;
export interface PluginConfigSnapshot {
  scopeFile?: string;
  revision: number;
  values: PluginConfigValues;
  overrides: PluginConfigValues;
  inherited: PluginConfigValues;
  sources: Record<string, "default" | "global" | "project" | "overlay">;
}
export interface PluginConfigUpdate {
  id: string;
  projectId: string | null;
  sessionId?: string | undefined;
  revision: number;
  /** Complete explicit overrides for this scope. Omitted keys inherit. */
  overrides: PluginConfigValues;
}
export interface PluginConfigApi {
  read(projectId?: string, sessionId?: string): Promise<PluginConfigSnapshot>;
}

export interface ConfigurationScope {
  readonly projectId: string | null;
  readonly sessionId?: string | undefined;
}
