import type { PluginRuntimeExtension } from "@modera/plugin-host";
import type { DesktopWindowService } from "../desktop-windows/desktop-window-service";

export function desktopWindowsExtension(
  available: (owner: string) => boolean,
  getService: () => Pick<DesktopWindowService, "open"> | undefined,
): PluginRuntimeExtension {
  return {
    context(entry) {
      if (!entry.source.manifest.permissions.includes("pal.desktop.windows"))
        return {};
      const owner = entry.source.manifest.id;
      const authorize = () => {
        entry.controller!.signal.throwIfAborted();
        if (!available(owner))
          throw new Error("Desktop window capability unavailable");
        const service = getService();
        if (!service) throw new Error("Desktop windows unavailable");
        return service;
      };
      return {
        desktopWindows: {
          async open(options) {
            const handle = await authorize().open(
              owner,
              options,
              entry.controller!.signal,
              entry.source.manifest.permissions.includes("pal.runs.observe"),
            );
            try {
              authorize();
            } catch (error) {
              await handle.close();
              throw error;
            }
            return {
              update: async (data) => {
                authorize();
                await handle.update(data);
              },
              close: () => handle.close(),
              onMessage: (listener) => {
                authorize();
                return handle.onMessage((message) => {
                  authorize();
                  listener(message);
                });
              },
            };
          },
        },
      };
    },
  };
}
