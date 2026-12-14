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
  contract: "yomni.connectors.catalog",
  apiVersion: 1,
} as const;
export const CONNECTOR_OPERATIONS_CONTRACT = {
  contract: "yomni.connectors.operations",
  apiVersion: 1,
} as const;
export const CONNECTOR_OAUTH_CONTRACT = {
  contract: "yomni.connectors.oauth",
  apiVersion: 1,
} as const;
/** Explicit access to editable secret configuration, without an execution lease. */
export const CONNECTOR_CONFIGURATION_READ_CONTRACT = {
  contract: "yomni.connectors.configuration.read",
  apiVersion: 1,
  transport: "clone",
} as const;
/** Resolved headers, environment and OAuth material are private execution configuration. */
export const MCP_CONFIGURATIONS_CONTRACT = {
  contract: "yomni.connectors.mcp-configurations",
  apiVersion: 1,
  transport: "reference",
} as const;
export const CONNECTOR_EVENTS_CONTRACT = {
  contract: "yomni.connectors.events",
  apiVersion: 1,
  transport: "reference",
} as const;
export interface ConnectorEventType {
  readonly name: string;
  readonly description?: string | undefined;
  readonly delivery: readonly ("poll" | "push" | "webhook")[];
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly payloadSchema: Readonly<Record<string, unknown>>;
}
export interface ConnectorEventOccurrence {
  readonly eventId: string;
  readonly name: string;
  readonly timestamp: string;
  readonly data: Record<string, unknown>;
  readonly cursor?: string | null | undefined;
}
export type ConnectorEventFrame =
  | {
      readonly kind: "active";
      readonly cursor: string | null;
      readonly heartbeatMs: number;
      readonly truncated: boolean;
    }
  | { readonly kind: "heartbeat"; readonly cursor: string | null }
  | { readonly kind: "event"; readonly event: ConnectorEventOccurrence }
  | { readonly kind: "error" | "terminated"; readonly code: number };
export interface ConnectorEventSource {
  readonly id: string;
  readonly name: string;
}
export interface ConnectorEventStream {
  readonly signal: AbortSignal;
  readonly frames: AsyncIterable<ConnectorEventFrame>;
  close(): void;
}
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

/** Stable draft identity. Display names and tool availability may change between turns. */
export const CONNECTOR_MENTION = "yomni.connectors.mention";
export function connectorResourceId(instance: string, tool?: string) {
  return JSON.stringify(tool ? [instance, tool] : [instance]);
}
export function readConnectorResource(id: string) {
  try {
    const parts: unknown = JSON.parse(id);
    if (
      Array.isArray(parts) &&
      (parts.length === 1 || parts.length === 2) &&
      parts.every((value) => typeof value === "string" && value.length > 0)
    ) {
      return {
        instance: parts[0] as string,
        tool: parts[1] as string | undefined,
      };
    }
  } catch {
    /* A removed or invalid reference cannot select another instance. */
  }
  return undefined;
}
export function canReferenceConnector(
  row?: import("./connectors").ConnectorInstance,
) {
  return (
    !!row &&
    row.connectionType === "mcp" &&
    row.enabled &&
    row.authState !== "signed-out" &&
    (row.state === "connected" ||
      (row.state === "disconnected" && !!row.onDemand)) &&
    row.tools.length > 0
  );
}
