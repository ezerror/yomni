import { ipcMain } from "electron";
const register = ipcMain.handle.bind(ipcMain);
const channels = new Map();
let sequence = 0;
function fixtureRequest(value) {
  if (!value || typeof value !== "object") return;
  if (value.method === "accountUsage" && value.input?.profileId)
    return {
      kind: value.kind === "call" ? "open" : "call",
      input: value.input,
    };
  if (
    ["next", "close"].includes(value.operation) &&
    typeof value.id === "string" &&
    value.id.startsWith("fixture-usage-")
  )
    return { kind: value.operation, id: value.id };
  return fixtureRequest(value.request);
}
// Mirror both regular and cancellable unary-call envelopes. The actual provider
// implementation is verified separately through its public contract and HTTP fixtures.
ipcMain.handle = (channel, handler) =>
  register(channel, (event, ...args) => {
    if (channel === "plugins:slot-call") {
      const request = args.map(fixtureRequest).find(Boolean);
      if (request?.kind === "close") {
        channels.delete(request.id);
        return { ok: true, value: undefined };
      }
      if (request?.kind === "next")
        return {
          ok: true,
          value: {
            done: false,
            value: structuredClone(channels.get(request.id)),
          },
        };
      const fixture =
        request?.input &&
        globalThis.providerUsageFixtures?.[request.input.profileId];
      if (fixture) {
        if (request.kind === "open") {
          const id = `fixture-usage-${++sequence}`;
          channels.set(id, structuredClone(fixture));
          return { ok: true, value: { id } };
        }
        return { ok: true, value: structuredClone(fixture) };
      }
    }
    return handler(event, ...args);
  });
await import("./bootstrap.mjs");
