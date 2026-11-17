import { ipcMain } from "electron";

// Fault injection stays in the isolated test launcher, outside the product host.
const register = ipcMain.handle.bind(ipcMain);
function discoversCli(value) {
  if (!value || typeof value !== "object") return false;
  return (
    (value.alias === "connections" && value.method === "discover") ||
    discoversCli(value.request)
  );
}
ipcMain.handle = (channel, handler) =>
  register(channel, (event, ...args) => {
    if (channel === "plugins:slot-call" && args.some(discoversCli)) {
      if (globalThis.cliDiscoveryFault === "throw")
        throw new Error(
          "Native CLI process execution requires the process permission",
        );
      if (globalThis.cliDiscoveryFault === "result")
        return {
          ok: true,
          value: [
            { adapterId: "codex", error: "spawn C:\\internal\\cli.exe ENOENT" },
          ],
        };
    }
    return handler(event, ...args);
  });
await import("./bootstrap.mjs");
