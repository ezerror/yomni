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
export type PluginSlotRequest =
  | {
      operation: "mount";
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
  | { operation: "module"; mount: string; handle: string };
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
  invoke(
    item: PluginSlotItem,
    request: {
      command: string;
      input?: unknown;
      readOnly?: boolean | undefined;
    },
  ): Promise<unknown>;
  dispose(): Promise<void>;
  /** Available only in trusted host UI; loaded from the contributing plugin's declared module. */
  loadComponent?(item: PluginSlotItem): Promise<unknown>;
}
export interface PluginSlotsApi {
  mount(input: {
    slot: string;
    context: Readonly<Record<string, unknown>>;
  }): Promise<PluginSlotMount>;
}
