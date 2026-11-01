import { afterEach, expect, it, vi } from "vitest";
import { ComputerService } from "../src/service";
import type { PluginContext } from "@anypal/plugin-sdk";
import type { ToolContext } from "@anypal/plugin-sdk/agent";
import type { Connection } from "../src/connection";
const services: ComputerService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.dispose()));
});
const context = (
  sessionId = "a",
  signal = new AbortController().signal,
): ToolContext => ({ sessionId, runId: "r", signal });
function fixture(call?: Connection["call"]) {
  const connections: Connection[] = [];
  const host = {
    storagePath: ".",
    pluginId: "pal.computer-use",
    grantedPermissions: new Set(),
    signal: new AbortController().signal,
    config: {
      read: async () => ({ values: { driverPath: process.execPath } }),
    },
  } as unknown as PluginContext;
  const factory = vi.fn(async () => {
    const connection: Connection = {
      tools: [
        { name: "get_window_state", inputSchema: {} },
        { name: "click", inputSchema: {} },
        { name: "run_script", inputSchema: {} },
      ],
      close: vi.fn(async () => {}),
      call: vi.fn(
        call ??
          (async () => ({
            structuredContent: {
              snapshot_id: "s00000001",
              capture_id: "capture-1",
            },
          })),
      ),
    };
    connections.push(connection);
    return connection;
  });
  const service = new ComputerService(host, factory);
  services.push(service);
  return { service, factory, connections };
}
const observation = {
  operation: "get_window_state",
  arguments: { pid: 42, window_id: 12 },
};
const click = {
  operation: "click",
  arguments: { pid: 42, window_id: 12, element_token: "s00000001:3" },
};
it("reuses a conversation connection, isolates conversations and consumes observations", async () => {
  const { service, factory, connections } = fixture();
  await service.execute("observe", observation, context());
  await service.execute("action", click, context());
  expect(factory).toHaveBeenCalledTimes(1);
  await expect(service.execute("action", click, context())).rejects.toThrow(
    "FRESH_OBSERVATION_REQUIRED",
  );
  expect(connections[0]!.close).toHaveBeenCalled();
  await service.execute("observe", observation, context("a"));
  await expect(service.execute("action", click, context("b"))).rejects.toThrow(
    "FRESH_OBSERVATION_REQUIRED",
  );
});
it("invalidates other conversations' observations after any mutation", async () => {
  const { service } = fixture();
  await service.execute("observe", observation, context("a"));
  await service.execute("observe", observation, context("b"));
  await service.execute("action", click, context("a"));
  await expect(service.execute("action", click, context("b"))).rejects.toThrow(
    "FRESH_OBSERVATION_REQUIRED",
  );
});
it("stop interrupts a pending operation, closes resources and blocks queued work until user resume", async () => {
  const { service, connections } = fixture(
    async (_name, _args, signal) =>
      new Promise((resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        }),
      ),
  );
  const first = service.execute("observe", observation, context());
  const failure = expect(first).rejects.toThrow("aborted");
  await vi.waitFor(() => expect(connections).toHaveLength(1));
  const queued = service.execute("observe", observation, context("b"));
  const stopped = expect(queued).rejects.toThrow("COMPUTER_USE_STOPPED");
  await service.stop();
  await failure;
  await stopped;
  expect(connections[0]!.close).toHaveBeenCalled();
  await expect(service.execute("tools", {}, context())).rejects.toThrow(
    "COMPUTER_USE_STOPPED",
  );
  service.resume();
  expect(await service.execute("tools", {}, context())).toMatchObject({
    tools: [{ operation: "get_window_state" }, { operation: "click" }],
  });
});
it("does not replay failures and ignores cancelled queued calls", async () => {
  const { service, factory, connections } = fixture(async () => {
    throw new Error("transport lost");
  });
  await expect(
    service.execute("observe", observation, context()),
  ).rejects.toThrow("transport lost");
  expect(factory).toHaveBeenCalledTimes(1);
  expect(connections[0]!.call).toHaveBeenCalledTimes(1);
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(
    service.execute("observe", observation, context("b", cancelled.signal)),
  ).rejects.toBeDefined();
  expect(factory).toHaveBeenCalledTimes(1);
});
it("keeps typed text, window metadata and screenshots out of activity history", async () => {
  const { service } = fixture();
  await service.execute("observe", observation, context());
  await service.execute(
    "action",
    {
      operation: "type_text",
      arguments: { pid: 42, window_id: 12, text: "PRIVATE TEXT" },
    },
    context(),
  );
  const status = await service.status(context());
  expect(JSON.stringify(status)).not.toContain("PRIVATE TEXT");
  expect(status.history[0]).toMatchObject({
    operation: "type_text",
    status: "completed",
  });
});
