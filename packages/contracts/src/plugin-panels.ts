import type { ToolContext } from "./plugins";

/** Owner-bound panel navigation available to trusted plugin backends. */
export interface PluginPanelsApi {
  open(
    id: string,
    resource: string | undefined,
    context: ToolContext,
  ): Promise<void>;
  close(
    id: string,
    resource: string | undefined,
    context: ToolContext,
  ): Promise<void>;
}
