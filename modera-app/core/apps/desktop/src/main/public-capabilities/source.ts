import type { BrowserWindow } from "electron";
import type { InteractionSource } from "@modera/plugin-host";
import type { ToolContext, PluginUiRequest } from "@modera/contracts";
export interface PublicSource extends InteractionSource {
  commandAuthority?: import("@modera/plugin-host").CommandAuthority | undefined;
  context: ToolContext;
  request: PluginUiRequest;
  window: BrowserWindow | undefined;
  taskSignal: AbortSignal;
  allowed?: readonly string[] | undefined;
  admits(capability: string): boolean;
}
