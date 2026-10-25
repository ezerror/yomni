import type { BrowserWindow } from "electron";
import type { InteractionSource } from "@anypal/plugin-host";
import type { ToolContext, PluginUiRequest } from "@anypal/contracts";
export interface PublicSource extends InteractionSource {
  commandAuthority?: import("@anypal/plugin-host").CommandAuthority | undefined;
  context: ToolContext;
  request: PluginUiRequest;
  window: BrowserWindow | undefined;
  taskSignal: AbortSignal;
  allowed?: readonly string[] | undefined;
  admits(capability: string): boolean;
}
