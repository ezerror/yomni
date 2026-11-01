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
/** Selection and activation are independent: enabled providers may wait for demand. */
export type PluginActivationMode = "startup" | "on-demand";
export interface PluginConfigSnapshot {
  revision: number;
  values: PluginConfigValues;
  overrides: PluginConfigValues;
  inherited: PluginConfigValues;
  sources: Record<string, "default" | "global" | "overlay">;
}
export interface PluginConfigUpdate {
  id: string;
  revision: number;
  /** Complete explicit application overrides. Omitted keys inherit. */
  overrides: PluginConfigValues;
}
export interface PluginConfigApi {
  read(): Promise<PluginConfigSnapshot>;
}

export interface ConfigurationScope {
  readonly projectId: string | null;
  readonly sessionId?: string | undefined;
}
