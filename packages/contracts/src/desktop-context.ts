import type { PluginContext, PluginModule, ToolContext } from "./plugins";

/** Desktop adapter capabilities. None are required by the plugin substrate. */
export interface DesktopPluginCapabilities {
  readonly desktopWindows?: import("./plugin-desktop-windows").PluginDesktopWindowsApi;
  readonly localData?: import("./plugin-local-data").PluginLocalDataApi;
  readonly webPages?: import("./web-pages").WebPagesApi;
  readonly sandboxDocuments?: import("./sandbox-documents").PluginSandboxDocumentsApi;
  readonly panels?: import("./plugin-panels").PluginPanelsApi;
  processPort?(
    context: ToolContext,
    processId: string,
  ): import("./terminal").PluginTerminalPort;
}

export interface DesktopPluginContext
  extends PluginContext,
    DesktopPluginCapabilities {}
export type DesktopPluginModule = PluginModule<DesktopPluginContext>;
