import type { ConfigurationScope } from "./plugin-config";
import type { MetadataLocales } from "./localization";
import type { McpServerConfig } from "./mcp";

/** A field is bound by the host, never substituted into executable command text. */
export interface ConnectorField {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly locales?: MetadataLocales;
  readonly secret?: boolean;
  readonly required?: boolean;
  readonly target: {
    readonly type: "header" | "env" | "query" | "url";
    readonly name: string;
    readonly prefix?: string;
  };
}

/** Static catalog metadata. A plugin may contribute many definitions in one package. */
export interface ConnectorDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly locales?: MetadataLocales;
  readonly category?: string;
  readonly icon?: string;
  readonly docsUrl?: string;
  readonly fields?: readonly ConnectorField[];
  readonly connection:
    | {
        readonly type: "mcp";
        readonly config: Omit<McpServerConfig, "id" | "name" | "enabled">;
      }
    | {
        readonly type: "native";
        /** IDs of this plugin's existing tools; their execution contracts are preserved. */
        readonly toolIds: readonly string[];
      };
}

export type ConnectorSource =
  | { readonly kind: "builtin" }
  | {
      readonly kind: "plugin";
      readonly pluginId: string;
      readonly name: string;
    }
  | { readonly kind: "custom" };

export interface ConnectorCatalogEntry extends ConnectorDefinition {
  readonly source: ConnectorSource;
  readonly available: boolean;
}

/** Public projection. Credentials and resolved MCP headers/env never cross this boundary. */
export interface ConnectorInstance {
  readonly id: string;
  readonly definitionId?: string;
  readonly name: string;
  readonly description: string;
  readonly icon?: string;
  readonly source: ConnectorSource;
  readonly connectionType: "mcp" | "native";
  readonly enabled: boolean;
  readonly enabledSource?: "default" | "global" | "project" | "overlay";
  readonly projectOverride?: boolean | null;
  readonly state:
    | "disconnected"
    | "connecting"
    | "connected"
    | "error"
    | "unavailable";
  readonly authState?: "signed-in" | "signed-out" | "authorizing";
  readonly onDemand?: true;
  readonly tools: readonly string[];
  readonly configuredFields: readonly string[];
  readonly fieldValues: Readonly<Record<string, string>>;
  readonly removable: boolean;
}

export interface ConnectorCreateInput {
  readonly definitionId: string;
  readonly name: string;
  readonly values?: Readonly<Record<string, string>> | undefined;
}

export interface ConnectorUpdateInput {
  readonly id: string;
  readonly name: string;
  /** Omitted fields retain stored values. Null explicitly clears a field. */
  readonly values?: Readonly<Record<string, string | null>> | undefined;
}

export interface ConnectorsApi {
  catalog(
    scope?: ConfigurationScope,
  ): Promise<readonly ConnectorCatalogEntry[]>;
  list(scope?: ConfigurationScope): Promise<readonly ConnectorInstance[]>;
  create(input: ConnectorCreateInput): Promise<string>;
  update(input: ConnectorUpdateInput): Promise<void>;
  connect(id: string, scope?: ConfigurationScope): Promise<void>;
  testConnection?(id: string, scope?: ConfigurationScope): Promise<void>;
  disconnect(id: string, scope?: ConfigurationScope): Promise<void>;
  setEnabled(
    id: string,
    enabled: boolean | null,
    scope?: ConfigurationScope,
  ): Promise<void>;
  login(id: string, scope?: ConfigurationScope): Promise<void>;
  cancelLogin(id: string): Promise<void>;
  logout(id: string): Promise<void>;
  remove(id: string): Promise<void>;
}
