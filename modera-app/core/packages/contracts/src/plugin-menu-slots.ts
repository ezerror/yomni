/** Plugin-owned menu positions. Content is host-routed data, never injected code. */
export interface PluginMenuSlot {
  readonly id: string;
  readonly title: string;
  readonly kind: "commandMenu";
  readonly version: number;
  readonly contextSchema: Readonly<Record<string, unknown>>;
}
export interface PluginMenuContribution {
  readonly id: string;
  readonly slot: string;
  readonly slotVersion: number;
  readonly title: string;
  readonly command: string;
}
export interface PluginMenuItem {
  readonly ticket: string;
  readonly title: string;
  readonly owner: string;
}
