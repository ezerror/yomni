/** Generic removal of persisted configuration scope, without any project or conversation policy. */
export const CONFIGURATION_LIFECYCLE_CONTRACT = {
  contract: "pal.platform.configuration-lifecycle",
  apiVersion: 1,
  transport: "clone",
} as const;
export const CONFIGURATION_CLEANUP_PERMISSION = "pal.configuration.cleanup";
export type ConfigurationCleanupScope =
  | { readonly projectId: string }
  | { readonly sessionId: string }
  | { readonly pluginId: string };
