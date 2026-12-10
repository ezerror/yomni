import type { PanelLauncherIcon } from "./plugin-ui";

export interface PanelMenuRequest {
  tabList?: {
    activeId: string;
    searchLabel: string;
    emptyLabel: string;
    closeLabel: string;
  };
  /** Host-resolved submenu edge; request input does not control this value. */
  submenuSide?: "left" | "right";
  variant?: "context" | "dropdown";
  width?: number;
  /** Maximum menu surface height in CSS pixels, with scrolling. */
  maxHeight?: number;
  tokens?: Record<string, string>;
  x: number;
  y: number;
  items: {
    id: string;
    label: string;
    disabled?: boolean;
    separator?: boolean;
    icon?: PanelLauncherIcon;
    /** Passive image; the icon remains the fallback when loading fails. */
    image?: string;
    children?: { id: string; label: string; disabled?: boolean }[];
    controls?: {
      /** Stepper: decrease, increase, and optional reset; actions leave the menu open. */
      value: string;
      buttons: { id: string; label: string; disabled?: boolean }[];
    };
  }[];
}

/** Native popup placement and a caller-declared menu frontend. */
export interface NativeMenuApi {
  prepare(frontend?: string, loading?: "eager" | "on-demand"): Promise<void>;
  state(): Promise<{ id: number; request: PanelMenuRequest | null }>;
  onChanged(
    listener: (state: { id: number; request: PanelMenuRequest | null }) => void,
  ): () => void;
  fit(id: number, height: number): Promise<void>;
  choose(id: number, action: string | null): Promise<void>;
  show(request: PanelMenuRequest, owner?: string): Promise<string | null>;
  action(id: number, action: string): Promise<void>;
  update(id: number, owner: string, request: PanelMenuRequest): Promise<void>;
  onAction(
    listener: (event: { id: number; owner?: string; action: string }) => void,
  ): () => void;
  dismiss(owner: string): Promise<void>;
}
