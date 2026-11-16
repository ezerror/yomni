import { it, expect, vi } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@yomni/agent-host";
import { ToolRegistry } from "@yomni/tool-runtime";
import { conversationOwner } from "./fixtures/conversation-owner";

it("keeps observation-only services available while deletion schedules declared cleanup owners", async () => {
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => "unused",
  );
  const service = { contract: "test.observer", apiVersion: 1 };
  runtime.add({
    manifest: {
      id: "test.observer",
      name: "observer",
      version: "1.0.0",
      apiVersion: 1,
      main: "index.cjs",
      permissions: ["yomni.runs.observe"],
      declarations: {},
      provides: { "test.observer.control": service },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "test.observer.control": {
            ...service,
            methods: {
              remove: {
                call: async () => {
                  runtime.setCleanupPending(runtime.sessionCleanupOwners());
                  return "deleted";
                },
              },
            },
          },
        },
      }),
    }),
  });
  runtime.add({
    manifest: {
      id: "test.cleanup",
      name: "cleanup",
      version: "1.0.0",
      apiVersion: 1,
      main: "index.cjs",
      permissions: ["yomni.runs.observe"],
      declarations: {},
      contributions: ["sessionDeleted"],
    },
    load: async () => ({
      activate: async () => ({ sessionDeleted: async () => {} }),
    }),
  });
  try {
    await runtime.reconcile(new Set(["test.observer", "test.cleanup"]));
    expect(runtime.sessionCleanupOwners()).toEqual(["test.cleanup"]);
    const handle = runtime.services.hostHandle(
      { provider: "test.observer", service: "test.observer.control" },
      service,
    );
    await expect(handle.call("remove", {})).resolves.toBe("deleted");
    expect(runtime.available("test.observer")).toBe(true);
    expect(runtime.available("test.cleanup")).toBe(false);
  } finally {
    await runtime.close();
  }
});

it("retains disabled plugin cleanup, delivers the host-bound choice, and retries failures", async () => {
  let enabled = true;
  const cleanup = vi.fn(async () => {});
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => enabled,
    async () => "unused",
  );
  runtime.add({
    manifest: {
      declarations: {},
      id: "test.cleanup",
      name: "cleanup",
      version: "1.0.0",
      apiVersion: 1,
      main: "index.cjs",
      contributions: ["sessionDeleted"],
      permissions: ["yomni.runs.observe"],
    },
    load: async () => ({ activate: async () => ({ sessionDeleted: cleanup }) }),
  });
  await runtime.reconcile(new Set(["test.cleanup"]));
  const event = { sessionId: "s", projectId: "p", forgetDerivedData: true };
  const signal = new AbortController().signal;
  expect(runtime.sessionCleanupOwners()).toEqual(["test.cleanup"]);
  enabled = false;
  expect(await runtime.cleanupSession("test.cleanup", event, signal)).toBe(
    false,
  );
  expect(cleanup).not.toHaveBeenCalled();
  enabled = true;
  runtime.setCleanupPending(["test.cleanup"]);
  expect(runtime.available("test.cleanup")).toBe(false);
  expect(runtime.available("test.cleanup")).toBe(false);
  cleanup.mockRejectedValueOnce(new Error("storage unavailable"));
  await expect(
    runtime.cleanupSession("test.cleanup", event, signal),
  ).rejects.toThrow("storage unavailable");
  expect(await runtime.cleanupSession("test.cleanup", event, signal)).toBe(
    true,
  );
  // Only the host's durable acknowledgement releases capabilities.
  expect(runtime.available("test.cleanup")).toBe(false);
  runtime.setCleanupPending([]);
  expect(runtime.available("test.cleanup")).toBe(true);
  expect(cleanup).toHaveBeenLastCalledWith(event, expect.any(AbortSignal));
  await runtime.close();
});

it("persists deletion and cleanup choice durably and acknowledges each plugin independently", async () => {
  let fail = false;
  const owner = await conversationOwner({
    faults: {
      recordRemove: async (_input, perform) => {
        if (fail) throw new Error("disk");
        return perform();
      },
      cleanupAcknowledge: async (_input, perform) => {
        if (fail) throw new Error("disk");
        return perform();
      },
    },
  });
  const service = owner.conversations;
  const stored = await owner.records.create({
    projectId: "p",
    title: "source",
  });
  const id = stored.id as import("@yomni/contracts").SessionId;
  fail = true;
  await expect(
    service.delete(id, { owners: ["a", "b"], forgetDerivedData: true }),
  ).rejects.toThrow("disk");
  expect(
    (await owner.records.get({ id, includeDeleted: true }))?.deletedAt,
  ).toBeUndefined();
  expect(await service.pendingPluginCleanups()).toEqual([]);
  fail = false;
  await service.delete(id, {
    owners: ["a", "b"],
    forgetDerivedData: true,
  });
  const reopened = (await owner.reopen()).conversations;
  expect(await reopened.pendingPluginCleanups()).toEqual([
    {
      sessionId: id,
      projectId: "p",
      owners: ["a", "b"],
      forgetDerivedData: true,
    },
  ]);
  fail = true;
  await expect(reopened.acknowledgePluginCleanup(id, "a")).rejects.toThrow(
    "disk",
  );
  fail = false;
  await reopened.acknowledgePluginCleanup(id, "a");
  expect((await reopened.pendingPluginCleanups())[0]?.owners).toEqual(["b"]);
  await reopened.acknowledgePluginCleanup(id, "b");
  expect(await reopened.pendingPluginCleanups()).toEqual([]);
  expect(await reopened.get(id)).toBeNull();
});
