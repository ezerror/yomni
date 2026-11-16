import type { PluginSource } from "@yomni/plugin-host";
import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import {
  REMOTE_WORKSPACE_READ,
  REMOTE_WORKSPACE_WRITE,
  REMOTE_WORKSPACE_PROCESS,
} from "@yomni/contracts/ssh";

/** Native I/O adapters consume remote routing through the same declared public services. */
export function nativeWorkspaceSource(): PluginSource {
  return {
    manifest: {
      id: "yomni.native-workspace",
      name: "Native workspace routing",
      version: "1.0.0",
      apiVersion: 1,
      main: "native",
      permissions: ["yomni.fs.read", "yomni.fs.write", "yomni.process.spawn"],
      declarations: {},
      requiresHost: {
        "yomni.context.catalog": 1,
        "yomni.context.selectService": 1,
        "yomni.context.lifetime": 2,
      },
      consumes: {
        remoteWorkspaceRead: {
          ...REMOTE_WORKSPACE_READ,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        remoteWorkspaceWrite: {
          ...REMOTE_WORKSPACE_WRITE,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        remoteWorkspaceProcess: {
          ...REMOTE_WORKSPACE_PROCESS,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => ({
      activate: async (host) => {
        workspaceServices(host);
        return {};
      },
    }),
  };
}
