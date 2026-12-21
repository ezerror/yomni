import type {
  PluginManifest,
  PluginStatus,
  PluginCommandDescriptor,
  TranslationContribution,
} from "./plugins";
import type { PluginUiChange, PluginUiDescriptor } from "./plugin-ui";
import type { PluginSettingsDescriptor } from "./plugin-settings";
import type { PluginConfigSnapshot, PluginConfigUpdate } from "./plugin-config";
import type { InteractionRecord } from "./public-interactions";
import type { TaskSnapshot } from "./public-tasks";
export const PLUGIN_CATALOG_CONTRACT = {
  contract: "yomni.plugins.catalog",
  apiVersion: 1,
  transport: "clone",
} as const;
export const PLUGIN_CONFIGURATION_CONTRACT = {
  contract: "yomni.plugins.configuration",
  apiVersion: 1,
  transport: "clone",
} as const;
export const PLUGIN_MANAGEMENT_CONTRACT = {
  contract: "yomni.plugins.management",
  apiVersion: 1,
  transport: "clone",
} as const;
export const PLUGIN_ASSETS_CONTRACT = {
  contract: "yomni.plugins.assets",
  apiVersion: 1,
  transport: "clone",
} as const;
export const PLATFORM_INTERACTIONS_CONTRACT = {
  contract: "yomni.platform.interactions",
  apiVersion: 1,
  transport: "clone",
} as const;
export const PLATFORM_TASKS_CONTRACT = {
  contract: "yomni.platform.tasks",
  apiVersion: 1,
  transport: "clone",
} as const;
/** Read-only task directory for activity observers that never cancel or dismiss tasks. */
export const PLATFORM_TASKS_CATALOG_CONTRACT = {
  contract: "yomni.platform.tasks.catalog",
  apiVersion: 1,
  transport: "clone",
} as const;
export const PLUGIN_READ_PERMISSION = "yomni.plugins.read";
export const PLUGIN_MANAGE_PERMISSION = "yomni.plugins.manage";
export const PLATFORM_PRESENTATION_READ_PERMISSION =
  "yomni.plugins.presentation.read";
export const PLATFORM_PRESENTATION_RESPOND_PERMISSION =
  "yomni.plugins.presentation.respond";

export interface PluginCatalogSnapshot {
  readonly plugins: readonly PluginStatus[];
  readonly errors: readonly { id: string; message: string }[];
  readonly configurationDiagnostics?: readonly {
    level: "default" | "global" | "project" | "overlay";
    severity: "error" | "warning";
    message: string;
  }[];
}
/** Static presentation data only. Tool declarations include unavailable owners
 * for historical messages. Only active contributions appear in the UI list. */
export interface PluginPresentationSnapshot {
  /** No potential contributor, including kind targets and legacy bindings. */
  readonly emptyUiSlots?: readonly string[];
  readonly plugins: readonly {
    readonly manifest: Pick<PluginManifest, "id" | "name" | "locales">;
    readonly toolDefinitions: PluginStatus["toolDefinitions"];
  }[];
  readonly ui: readonly PluginUiDescriptor[];
}

/** Read a subset of the ordinary status rows, including disabled owners.
 * Filtering changes neither availability nor the caller's permissions. */
export type PluginCatalogSelection =
  | { readonly id: string }
  | { readonly declares: "theme" | "hostInjection" };

export interface PluginCatalogRequest {
  readonly refresh?: boolean;
}
/** Metadata only. Registration/availability describes the current scope, never grants access. */
export interface PluginDevelopmentCatalog {
  readonly services: readonly {
    readonly owner: string;
    readonly name: string;
    readonly contract: string;
    readonly apiVersion: number;
    readonly transport: "clone" | "reference";
    readonly available: boolean;
    readonly methods: Readonly<
      Record<
        string,
        {
          readonly requiredPermissions: readonly string[];
          readonly stream: boolean;
          readonly timeoutMs: number;
        }
      >
    >;
    readonly events: Readonly<
      Record<
        string,
        {
          readonly requiredPermissions: readonly string[];
          readonly completion: boolean;
          readonly timeoutMs: number;
        }
      >
    >;
  }[];
  readonly slots: readonly {
    readonly owner: string;
    readonly definition: import("./plugin-slots").PluginSlotDefinition;
  }[];
  readonly kinds: readonly {
    readonly owner: string;
    readonly definition: import("./plugin-slots").PluginKindDefinition;
  }[];
  readonly permissions: readonly {
    readonly owner: string;
    readonly definition: import("./plugin-declarations").PluginPermissionDefinition;
  }[];
  readonly commands: readonly {
    readonly owner: string;
    readonly definition: import("./plugin-declarations").PluginCommandDeclaration;
    readonly available: boolean;
  }[];
  /** Includes inactive installed providers; their methods are unknown until registered. */
  readonly plugins: readonly {
    readonly id: string;
    readonly enabled: boolean;
    readonly state: PluginStatus["state"];
    readonly provides: NonNullable<PluginManifest["provides"]>;
    readonly declarations: NonNullable<PluginManifest["declarations"]>;
  }[];
}
export interface PluginEnableRequest {
  readonly id: string;
  readonly enabled: boolean;
  readonly token?: string;
}
export interface PluginEnableConfirmation {
  readonly token: string;
  readonly manifest: PluginManifest;
  readonly members?: readonly PluginManifest[];
  readonly reviewRequired?: boolean;
}
/** Packaged module bytes only. No filesystem reader or executable callback crosses the service. */
export interface PluginModuleAsset {
  readonly body: Uint8Array;
  readonly mime: string;
}
export interface PluginFrontendModule {
  readonly owner: string;
  readonly frontend: string;
  readonly entry: string;
  readonly scopeKey?: string;
}
export interface PluginCatalogOperations {
  select: {
    input: PluginCatalogSelection;
    output: Pick<PluginCatalogSnapshot, "plugins">;
  };
  presentation: {
    input: Record<string, never>;
    output: PluginPresentationSnapshot;
  };
  development: {
    input: Record<string, never>;
    output: PluginDevelopmentCatalog;
  };
  defaultProviders: {
    input: Record<string, never>;
    output: readonly import("./plugin-providers").PluginProviderSnapshot[];
  };
  providerApprovals: {
    input: Record<string, never>;
    output: readonly import("./plugin-providers").ProviderDelegationGrant[];
  };
  fileAccessList: {
    input: { owner: string };
    output: readonly { id: string; path: string; write: boolean }[];
  };
  list: { input: PluginCatalogRequest; output: PluginCatalogSnapshot };
  ui: { input: Record<string, never>; output: readonly PluginUiDescriptor[] };
  slotCatalog: {
    input:
      | { kind: import("./plugin-slots").PluginKindRef }
      | { slot: string; version: number };
    output: import("./plugin-slots").PluginSlotCatalogSnapshot;
  };
  settings: {
    input: Record<string, never>;
    output: readonly PluginSettingsDescriptor[];
  };
  commands: {
    input: Record<string, never>;
    output: readonly PluginCommandDescriptor[];
  };
  translations: {
    input: Record<string, never>;
    output: readonly TranslationContribution[];
  };
}
export interface PluginConfigurationOperations {
  read: { input: { id: string }; output: PluginConfigSnapshot };
  save: { input: PluginConfigUpdate; output: void };
}
export interface PluginAssetOperations {
  frontendModule: {
    input: { owner: string; frontend: string; settings?: boolean };
    output: PluginFrontendModule;
  };
  frontendAsset: {
    input: {
      owner: string;
      frontend: string;
      path: string;
      settings?: boolean;
    };
    output: PluginModuleAsset;
  };
  hostRenderer: { input: { owner: string; name: string }; output: string };
  hostRendererAsset: {
    input: { owner: string; name: string; path: string };
    output: PluginModuleAsset;
  };
  themeBackground: { input: { owner: string }; output: string | null };
  hostInjection: {
    input: { owner: string };
    output: { script?: string; stylesheet?: string };
  };
}
export type PluginCatalogChange = PluginUiChange;
export interface PlatformInteractionOperations {
  list: { input: Record<string, never>; output: InteractionRecord[] };
  respond: {
    input: { id: string; value: boolean | string | null };
    output: void;
  };
  action: { input: { id: string; action: string }; output: void };
}
export interface PlatformTaskOperations {
  list: { input: Record<string, never>; output: TaskSnapshot[] };
  result: { input: { id: string }; output: unknown };
  cancel: { input: { id: string }; output: void };
  dismiss: { input: { id: string }; output: void };
}

export interface PluginManagementOperations {
  setDefaultProvider: {
    input: { capability: string; version: number; provider?: string };
    output: void;
  };
  revokeProviderApproval: { input: { id: string }; output: void };
  chooseFileAccess: { input: { owner: string; write: boolean }; output: void };
  removeFileAccess: { input: { owner: string; id: string }; output: void };
  prepareEnable: {
    input: Omit<PluginEnableRequest, "token">;
    output: PluginEnableConfirmation;
  };
  setEnabled: { input: PluginEnableRequest; output: void };
  importDirectory: { input: { path?: string }; output: void };
  remove: { input: { id: string; clearData?: boolean }; output: void };
  reimportChangedId: { input: { id: string }; output: string };
  marketSnapshot: {
    input: { refresh?: boolean };
    output: import("./plugin-market").PluginMarketSnapshot;
  };
  installationProgress: {
    input: Record<string, never>;
    output: import("./plugin-market").PluginInstallProgress[];
  };
  packagePreparation: {
    input: Record<string, never>;
    output: import("./plugin-market").PluginPackagePreparation | null;
  };
  cancelPackagePreparation: { input: Record<string, never>; output: void };
  configureMarket: {
    input: import("./plugin-market").PluginMarketSource;
    output: void;
  };
  addPackage: { input: { selector: string }; output: void };
  planInstall: {
    input: { id: string; digest: string };
    output: import("./plugin-market").PluginInstallPlan;
  };
  confirmInstall: { input: { token: string }; output: void };
  discardInstallPlan: { input: { token: string }; output: void };
  checkUpdates: { input: Record<string, never>; output: void };
  cancelPending: { input: Record<string, never>; output: void };
  applyPendingNow: { input: Record<string, never>; output: void };
  importPackage: {
    input: { path?: string };
    output: import("./plugin-market").PluginInstallPlan | undefined;
  };
  rollback: { input: { id: string; digest: string }; output: void };
  versions: {
    input: { id: string };
    output: import("./plugin-market").PluginPackageRecord[];
  };
  prepareRevision: {
    input: {
      sources: import("./plugin-revisions").RevisionFiles;
      parent?: string;
    };
    output: import("./plugin-revisions").PluginRevision;
  };
  revisions: {
    input: { id: string };
    output: import("./plugin-revisions").PluginRevision[];
  };
  installRevision: { input: { id: string }; output: void };
  readRevision: {
    input: { id: string };
    output: {
      revision: import("./plugin-revisions").PluginRevision;
      sources: import("./plugin-revisions").RevisionFiles;
    };
  };
  deployRevision: {
    input: { id: string; open?: boolean };
    output: {
      pluginId: string;
      revisionId: string;
      enabled: true;
      opened: boolean;
    };
  };
  replaceRevision: { input: { id: string }; output: void };
  previewRevision: {
    input: { id: string };
    output: import("./plugin-revisions").RevisionPreview | null;
  };
  revisionPreviews: {
    input: { id: string };
    output: import("./plugin-revisions").RevisionPreview[];
  };
}
