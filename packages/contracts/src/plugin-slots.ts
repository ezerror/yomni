import type {
  FrontendServiceCallRequest,
  FrontendServiceOpenRequest,
  FrontendServiceTransport,
} from "./frontend-services";

/** Versioned data contracts; names do not imply inheritance. */
export interface PluginKindRef {
  readonly id: string;
  readonly version: number;
}
export interface PluginKindDefinition extends PluginKindRef {
  readonly mode?: "data" | "ui";
  readonly extends?: readonly PluginKindRef[];
  readonly contextSchema?: Readonly<Record<string, unknown>>;
  readonly contentSchema?: Readonly<Record<string, unknown>>;
}
export interface PluginSlotDefinition {
  readonly id: string;
  readonly version: number;
  readonly kind: PluginKindRef;
  /** Optional presentation semantics for portable renderers accepted by this owner. */
  readonly presentation?: import("./plugin-ui").PluginUiPresentation;
  /** Previous IDs accepted for contributions of this version. Mounts still use id. */
  readonly contributionAliases?: readonly string[];
}
export interface PluginSlotContribution {
  readonly id: string;
  readonly target:
    | { readonly slot: string; readonly version: number }
    | { readonly kind: string; readonly version: number };
  readonly content: Readonly<Record<string, unknown>>;
  /** Explicit entry-point capabilities, including private commands owned by this contributor. */
  readonly commands?: readonly string[];
}
export interface PluginSlotItem {
  readonly id: string;
  readonly owner: string;
  readonly handle: string;
  readonly content: Readonly<Record<string, unknown>>;
}
export interface PluginSlotSnapshot {
  readonly revision: number;
  readonly mode: "data" | "ui";
  readonly context: Readonly<Record<string, unknown>>;
  readonly contributions: readonly PluginSlotItem[];
  readonly diagnostics: readonly string[];
}
/** Metadata only: directory reads do not mount a view or grant contribution capabilities. */
export interface PluginSlotCatalogItem {
  readonly id: string;
  readonly owner: string;
  readonly generation: number;
  readonly content: Readonly<Record<string, unknown>>;
}
export interface PluginSlotCatalogSnapshot {
  readonly revision: number;
  readonly contributions: readonly PluginSlotCatalogItem[];
  readonly diagnostics: readonly string[];
}
export type PluginSlotServiceRequest =
  | ({ operation: "call" } & FrontendServiceCallRequest)
  | ({ operation: "open" } & FrontendServiceOpenRequest)
  | { operation: "next" | "close"; id: string };
export type PluginSlotRequest =
  | {
      operation: "mount";
      /** Transport hint for an immediately consumed UI component. */
      preload?: true | undefined;
      slot: string;
      context: Readonly<Record<string, unknown>>;
    }
  | { operation: "snapshot"; mount: string }
  | { operation: "dispose"; mount: string }
  | {
      operation: "update";
      mount: string;
      context: Readonly<Record<string, unknown>>;
    }
  | {
      operation: "invoke";
      mount: string;
      handle: string;
      command: string;
      input?: unknown;
      /** Narrow this invocation to commands declared read-only. */
      readOnly?: boolean | undefined;
    }
  | {
      operation: "renderView";
      mount: string;
      handle: string;
      action?: import("./plugin-ui").PluginUiRequest["action"] | undefined;
    }
  | { operation: "module"; mount: string; handle: string }
  | {
      operation: "service";
      mount: string;
      handle: string;
      request: PluginSlotServiceRequest;
    }
  | {
      operation: "nested";
      mount: string;
      handle: string;
      request: PluginSlotRequest;
    };
/** Capabilities bound to one actual contribution and its current mount generation. */
export interface PluginSlotComponentApi {
  readonly services: FrontendServiceTransport;
  readonly slots: PluginSlotsApi;
}
export interface PluginSlotMount {
  readonly id: string;
  onDispose(listener: () => void): () => void;
  snapshot(): Promise<PluginSlotSnapshot>;
  subscribe(
    listener: (snapshot: PluginSlotSnapshot) => void,
    onError?: (error: unknown) => void,
  ): () => void;
  update(input: {
    context: Readonly<Record<string, unknown>>;
  }): Promise<PluginSlotSnapshot>;
  renderView(
    item: PluginSlotItem,
    action?: NonNullable<import("./plugin-ui").PluginUiRequest["action"]>,
  ): Promise<import("./plugin-ui").PluginUiView>;
  invoke(
    item: PluginSlotItem,
    request: {
      command: string;
      input?: unknown;
      readOnly?: boolean | undefined;
    },
  ): Promise<unknown>;
  services(item: PluginSlotItem): FrontendServiceTransport;
  slots(item: PluginSlotItem): PluginSlotsApi;
  dispose(): Promise<void>;
  /** Available only in trusted host UI; loaded from the contributing plugin's declared module. */
  loadComponent?(item: PluginSlotItem): Promise<unknown>;
}
export interface PluginSlotsApi {
  /** Raw slot operations retain this API's bound source and lifetime. */
  call(request: PluginSlotRequest): Promise<unknown>;
  mount(input: {
    slot: string;
    context: Readonly<Record<string, unknown>>;
  }): Promise<PluginSlotMount>;
}
