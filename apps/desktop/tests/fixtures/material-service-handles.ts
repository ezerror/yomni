import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts";

/** Data-only service endpoints around spies; no private attachment implementation. */
export function materialServiceHandles(attachments: {
  uploadMaterials?: (...args: any[]) => Promise<unknown>;
  resolveMaterials?: (...args: any[]) => Promise<unknown>;
  extractMaterial?: (...args: any[]) => Promise<unknown>;
  remove?: (...args: any[]) => Promise<unknown>;
}) {
  return {
    serviceConnections: () =>
      [] as import("@anypal/contracts").PluginServiceConnection[],
    resourceSignal: () => new AbortController().signal,
    frontendServiceHandle: async (
      _owner: string,
      alias: string,
      _scope?: ServiceCallScope,
    ): Promise<ServiceHandle> => ({
      apiVersion: 1,
      async call(method, input) {
        const value = input as {
          scope: unknown;
          files: unknown;
          ids: unknown;
          id: unknown;
        };
        if (alias === "attachmentContent" && method === "remove")
          return attachments.remove?.(value.ids);
        if (alias === "attachmentMaterialsWrite" && method === "upload")
          return attachments.uploadMaterials?.(value.scope, value.files);
        if (alias === "attachmentMaterialsRead" && method === "resolve")
          return attachments.resolveMaterials?.(value.scope, value.ids);
        if (alias === "attachmentMaterialsRead" && method === "extract")
          return attachments.extractMaterial?.(value.scope, value.id);
        throw new Error("Unexpected material service call");
      },
      stream() {
        throw new Error("No material stream");
      },
      subscribe() {
        throw new Error("No material subscription");
      },
    }),
  };
}
