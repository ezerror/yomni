import type { BrowserWindow } from "electron";
import type { PluginUiRequest } from "@yomni/contracts";

/** Identity and lifetime admitted by a native frontend or a host-rendered UI lease. */
export interface NativeWorkbenchSource {
  readonly owner: string;
  readonly projectId: string;
  readonly request: PluginUiRequest;
  readonly parent: BrowserWindow;
  readonly signal: AbortSignal;
  readonly pickedWorkspaceDirectories: Set<string>;
  available(): boolean;
}
