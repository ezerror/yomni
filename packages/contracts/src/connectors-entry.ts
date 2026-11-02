export type {
  ConnectorDefinition,
  ConnectorField,
  ConnectorCatalogEntry,
  ConnectorInstance,
  ConnectorCreateInput,
  ConnectorUpdateInput,
  ConnectorsApi,
} from "./connectors";
export type { ConfigurationScope } from "./plugin-config";
export type { McpServerConfig, McpServerStatus } from "./mcp";

export const CONNECTOR_CATALOG_CONTRACT = {
  contract: "pal.connectors.catalog",
  apiVersion: 1,
} as const;
export const CONNECTOR_OPERATIONS_CONTRACT = {
  contract: "pal.connectors.operations",
  apiVersion: 1,
} as const;
export const CONNECTOR_OAUTH_CONTRACT = {
  contract: "pal.connectors.oauth",
  apiVersion: 1,
} as const;
/** Explicit access to editable secret configuration, without an execution lease. */
export const CONNECTOR_CONFIGURATION_READ_CONTRACT = {
  contract: "pal.connectors.configuration.read",
  apiVersion: 1,
  transport: "clone",
} as const;
/** Resolved headers, environment and OAuth material are private execution configuration. */
export const MCP_CONFIGURATIONS_CONTRACT = {
  contract: "pal.connectors.mcp-configurations",
  apiVersion: 1,
  transport: "reference",
} as const;
export interface McpConfigurationSnapshot {
  readonly revision: string;
  readonly configurations: readonly import("./mcp").McpServerConfig[];
  /** Cancels when the selected scope/configuration or provider/caller activation changes. */
  readonly signal: AbortSignal;
}
export interface ConnectorConfigurationProjection
  extends Omit<import("./mcp").McpServerConfig, "env" | "headers" | "args"> {
  readonly configuredArguments: number;
  readonly configuredEnvironment: readonly string[];
  readonly configuredHeaders: readonly string[];
}

export interface McpInstallPlan extends ConnectorConfigurationProjection {
  readonly kind: "mcp";
}
export interface McpInstallResult {
  readonly status: "installed" | "already_installed";
  readonly server?: import("./mcp").McpServerStatus;
  readonly message: string;
}
