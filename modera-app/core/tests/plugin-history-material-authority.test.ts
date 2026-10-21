import { expect, test, vi } from "vitest";
import type { PluginPermission, ToolContext } from "@modera/contracts";
import type { PluginRuntimeEntry } from "@modera/plugin-host";
import { AgentContributions } from "../packages/agent-host/src/agent-contributions";
import { ToolRegistry } from "../packages/agent-host/src/tool-registry";

const command = {
  action: "material" as const,
  attachmentId: "22222222-2222-4222-8222-222222222222",
};
const context = {
  projectId: "project",
  sessionId: "session",
  runId: "run",
  signal: new AbortController().signal,
};
function fixture(
  permissions: PluginPermission[] = ["pal.history.read", "pal.storage.read"],
) {
  let available = true;
  const entry: PluginRuntimeEntry = {
    source: {
      manifest: {
        apiVersion: 1,
        id: "example.canvas",
        name: "Canvas",
        version: "1.0.0",
        main: "index.cjs",
        permissions,
      },
      load: async () => ({ activate: async () => ({}) }),
    },
    controller: new AbortController(),
    disposers: [],
    calls: new Set(),
    state: "active",
  };
  const execute = vi.fn(async () => "native history");
  const executeOwned = vi.fn(
    async (_owner: string, _command: unknown, _context: ToolContext) =>
      "material text",
  );
  const agent = new AgentContributions(
    new ToolRegistry(),
    () => available,
    () => true,
    () => {},
    { execute, executeOwned },
  );
  return {
    api: agent.context(entry).history,
    entry,
    execute,
    executeOwned,
    revoke: () => {
      available = false;
    },
  };
}

test("material history binds owner in the runtime, not in plugin context or arguments", async () => {
  const f = fixture();
  expect(Object.keys(f.api!)).toEqual(["execute"]);
  expect(
    await f.api!.execute(command, {
      ...context,
      pluginId: "foreign",
    } as typeof context),
  ).toBe("material text");
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.executeOwned).toHaveBeenCalledWith(
    "example.canvas",
    command,
    expect.objectContaining({ projectId: "project" }),
  );
  expect(f.executeOwned.mock.calls[0]![2].signal).not.toBe(context.signal);
  expect(f.entry.calls.size).toBe(0);
  await f.api!.execute({ action: "conversations" }, context);
  expect(f.execute).toHaveBeenCalledOnce();
});

test("material history requires both permissions and withholds results after revocation or cancellation", async () => {
  const missing = fixture(["pal.history.read"]);
  await expect(missing.api!.execute(command, context)).rejects.toThrow(
    "Material history capability unavailable",
  );
  expect(missing.executeOwned).not.toHaveBeenCalled();
  expect(fixture(["pal.storage.read"]).api).toBeUndefined();
  const revoked = fixture();
  revoked.executeOwned.mockImplementationOnce(async () => {
    revoked.revoke();
    return "private text";
  });
  await expect(revoked.api!.execute(command, context)).rejects.toThrow(
    "History capability unavailable",
  );
  expect(revoked.entry.calls.size).toBe(0);
  const cancelled = fixture();
  cancelled.executeOwned.mockImplementationOnce(async () => {
    cancelled.entry.controller!.abort();
    return "private text";
  });
  await expect(cancelled.api!.execute(command, context)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(cancelled.entry.calls.size).toBe(0);
});
