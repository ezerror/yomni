import type { ToolContext } from "./plugins";

export interface PluginPanelSplitSource {
  readonly resource?: string | undefined;
  /** Horizontal places the new panel on the right, vertical below. */
  readonly axis: "horizontal" | "vertical";
}

export interface PluginPanelOpenOptions {
  /** Open a new instance beside the panel invoking the current command. */
  readonly splitFrom?: PluginPanelSplitSource;
}

export interface PluginPanelRevealTarget {
  readonly sessionId: string;
  /** Check that the plugin's backing resource is still available before navigation. */
  assertAvailable?(): void;
}

/** Owner-bound panel navigation available to trusted plugin backends. */
export interface PluginPanelsApi {
  open(
    id: string,
    resource: string | undefined,
    context: ToolContext,
    options?: PluginPanelOpenOptions,
  ): Promise<void>;
  /** Reveal an owned panel in another conversation bound to the same workspace. */
  reveal?(
    id: string,
    resource: string | undefined,
    context: ToolContext,
    target: PluginPanelRevealTarget,
  ): Promise<void>;
  close(
    id: string,
    resource: string | undefined,
    context: ToolContext,
  ): Promise<void>;
}
