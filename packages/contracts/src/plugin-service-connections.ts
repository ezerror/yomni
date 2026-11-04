import type { PluginServiceRequirement, ServiceBinding } from "./plugins";

export type PluginServiceConnectionState =
  | "connected"
  | "binding-missing"
  | "binding-ambiguous"
  | "provider-missing"
  | "provider-disabled"
  | "provider-unapproved"
  | "provider-error"
  | "provider-deferred"
  | "provider-unavailable"
  | "service-missing"
  | "contract-mismatch"
  | "version-mismatch"
  | "transport-mismatch"
  | "permission-denied"
  | "consumer-inactive"
  | "consumer-unavailable"
  | "selection-expired"
  | "restart-required";

/** Runtime facts for a declared alias/provider pair; concurrent explicit selections have separate entries. */
export interface PluginServiceConnection {
  readonly alias: string;
  readonly requirement: PluginServiceRequirement;
  readonly selection?: "operation";
  /** The actual activation/dynamic binding, or the selected assignment before activation. */
  readonly binding?: ServiceBinding;
  readonly state: PluginServiceConnectionState;
  /** A pending assignment or absent/revoked static handle requires reactivation. */
  readonly restartRequired: boolean;
  readonly pendingBinding?: ServiceBinding;
  readonly offeredVersion?: number;
}
