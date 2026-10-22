import type { MetadataLocales } from "./localization";
import type { PluginConfigSnapshot, PluginConfigValues } from "./plugin-config";
export interface PluginSettingsDefinition {
  /** Opt in to a full-width settings surface; omitted pages keep the standard width. */
  width?: "standard" | "wide";
  /** Legacy sidebar placement; retained for older manifests, no longer used by the host. */
  group?: "workspace" | "connections" | "statistics";
  /** Render into the host settings anchor from an approved host injection. */
  renderMode?: "host-injection";
  /** Keep the native surface hidden until frontend.ready() signals its first content commit. */
  waitForReady?: boolean;
  title: string;
  frontend: string;
  locales?: MetadataLocales;
}
export interface PluginSettingsDescriptor extends PluginSettingsDefinition {
  id: string;
  enabled: boolean;
  /** Presentation hint copied from the owning plugin manifest. */
  icon?: string;
}
/** Settings has a scope, never a fabricated conversation/run. */
export interface PluginSettingsRequest {
  kind: "settings";
  page?: string;
  id: string;
  projectId: string | null;
  sessionId?: string;
  locale: string;
}
export interface PluginSettingsContribution {
  /** Bounded deadline for user actions; default 15 seconds, maximum 120 seconds. */
  timeoutMs?: number;
  /** Commands exposed by this settings page; implementations use the shared registry. */
  commands: readonly string[];
}
export interface PluginSettingsApi {
  read(scope?: "global" | "project"): Promise<PluginConfigSnapshot>;
  save(
    revision: number,
    overrides: PluginConfigValues,
    scope?: "global" | "project",
  ): Promise<void>;
  pickFile(): Promise<string | null>;
}
