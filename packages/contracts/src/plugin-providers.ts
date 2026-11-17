import type { ToolContext } from "./plugins";
export interface PluginCapabilityReference {
  readonly id: string;
  readonly version: number;
}
export interface PluginCapabilityDefinition extends PluginCapabilityReference {
  readonly title: string;
  readonly approval?:
    | {
        readonly fields: readonly {
          key: string;
          label: string;
          format?: "text" | "workspace-path" | undefined;
        }[];
      }
    | undefined;
  readonly locales?:
    | Readonly<
        Record<
          string,
          {
            title?: string | undefined;
            labels?: Readonly<Record<string, string>> | undefined;
          }
        >
      >
    | undefined;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}
export interface PluginProviderContribution {
  readonly id: string;
  readonly capability: string;
  readonly version: number;
  readonly title: string;
  readonly command: string;
}
export interface PluginProviderSnapshot extends PluginCapabilityReference {
  readonly title: string;
  readonly locales?: PluginCapabilityDefinition["locales"];
  readonly selected?: string | undefined;
  readonly providers: readonly { id: string; title: string }[];
}
export interface PluginProvidersApi {
  isAvailable(capability: string, version?: number): Promise<boolean>;
  execute<T = unknown>(
    capability: string,
    input: unknown,
    version?: number,
  ): Promise<T | undefined>;
  onChanged(listener: () => void): () => void;
}
export interface PluginBackendProvidersApi {
  isAvailable(
    capability: string,
    context: ToolContext,
    version?: number,
  ): boolean;
  execute<T = unknown>(
    capability: string,
    input: unknown,
    context: ToolContext,
    version?: number,
  ): Promise<T | undefined>;
}

/** Remembered delegation, scoped to the current account/project and exact contracts. */
export interface ProviderDelegationGrant {
  readonly id: string;
  readonly source: string;
  readonly capability: string;
  readonly provider: string;
  readonly version: number;
  readonly createdAt: string;
}
