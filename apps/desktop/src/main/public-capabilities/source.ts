import type { BrowserWindow } from "electron";
import type { InteractionSource } from "@pal/plugin-host";
import type { ToolContext, PluginUiRequest } from "@pal/contracts";
export interface PublicSource extends InteractionSource {
  commandAuthority?: import("@pal/plugin-host").CommandAuthority | undefined;
  context: ToolContext;
  request: PluginUiRequest;
  window: BrowserWindow | undefined;
  taskSignal: AbortSignal;
  allowed?: readonly string[] | undefined;
  admits(capability: string): boolean;
}
