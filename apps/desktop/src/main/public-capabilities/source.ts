import type { BrowserWindow } from "electron";
import type { InteractionSource } from "@yomni/plugin-host";
import type { ToolContext, PluginUiRequest } from "@yomni/contracts";
export interface PublicSource extends InteractionSource {
  commandAuthority?: import("@yomni/plugin-host").CommandAuthority | undefined;
  context: ToolContext;
  request: PluginUiRequest;
  window: BrowserWindow | undefined;
  taskSignal: AbortSignal;
  allowed?: readonly string[] | undefined;
  admits(capability: string): boolean;
}
