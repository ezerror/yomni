import type { PluginSlotItem, PluginSlotMount } from "./plugin-slots";

export interface WorkspaceModeEntry {
  readonly item: PluginSlotItem;
  readonly mount: PluginSlotMount;
  readonly title: string;
  readonly order: number;
  readonly isDefault: boolean;
}

/** A layout-owned view capability; it carries no domain service clients. */
export interface WorkspaceModes {
  readonly entries: readonly WorkspaceModeEntry[];
  readonly active?: WorkspaceModeEntry | undefined;
  select(id: string): void;
}

export interface ApplicationLayoutRegions<Node = unknown> {
  readonly sidebar: Node;
  readonly main: Node;
  readonly navigation?: Node;
  readonly header?: Node;
  readonly right?: Node;
  readonly bottom?: Node;
  readonly overlay?: Node;
  readonly sidebarWidth?: number;
  readonly className?: string;
  readonly navigationMerged?: boolean;
  readonly navigationDocked?: boolean;
}
