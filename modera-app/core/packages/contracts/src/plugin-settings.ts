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
export interface PluginSettingsContext {
  projectId?: string;
  signal: AbortSignal;
}
interface SettingsContributionBase {
  /** Bounded deadline for user actions; default 15 seconds, maximum 120 seconds. */
  timeoutMs?: number;
}
export type PluginSettingsContribution = SettingsContributionBase &
  (
    | {
        /** Commands exposed by this settings page; implementations use the shared registry. */
        commands: readonly string[];
        actions?: never;
        act?: never;
      }
    | {
        commands?: never;
        actions: readonly string[];
        act(
          action: { id: string; value?: string },
          context: PluginSettingsContext,
        ): Promise<unknown>;
      }
  );
export interface PluginSettingsApi {
  /** Bound to the actual settings page, without a conversation or workspace. */
  commands?: { execute<T = unknown>(id: string, input: unknown): Promise<T> };
  read(scope?: "global" | "project"): Promise<PluginConfigSnapshot>;
  save(
    revision: number,
    overrides: PluginConfigValues,
    scope?: "global" | "project",
  ): Promise<void>;
  action(id: string, value?: string): Promise<unknown>;
  pickFile(): Promise<string | null>;
}
