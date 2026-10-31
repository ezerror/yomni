import { it, expect, vi } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import { ToolRegistry } from "@anypal/agent-host";
import type { Conversation, SessionId } from "@anypal/contracts";
import { ConversationService } from "../src/main/services/conversation-service";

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
      permissions: ["pal.runs.observe"],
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
      permissions: ["pal.runs.observe"],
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
      permissions: ["pal.runs.observe"],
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
  expect(runtime.available("test.cleanup", "p")).toBe(false);
  expect(runtime.available("test.cleanup", "another-project")).toBe(false);
  cleanup.mockRejectedValueOnce(new Error("storage unavailable"));
  await expect(
    runtime.cleanupSession("test.cleanup", event, signal),
  ).rejects.toThrow("storage unavailable");
  expect(await runtime.cleanupSession("test.cleanup", event, signal)).toBe(
    true,
  );
  // Only the host's durable acknowledgement releases capabilities.
  expect(runtime.available("test.cleanup", "p")).toBe(false);
  runtime.setCleanupPending([]);
  expect(runtime.available("test.cleanup", "p")).toBe(true);
  expect(cleanup).toHaveBeenLastCalledWith(event, expect.any(AbortSignal));
  await runtime.close();
});

it("persists deletion and cleanup choice atomically and acknowledges each plugin independently", async () => {
  let stored: Conversation = {
    id: "s" as SessionId,
    projectId: "p",
    title: "source",
    messages: [],
    createdAt: "now",
    updatedAt: "now",
  };
  let fail = false;
  const repository = {
    list: async () => [stored],
    get: async () => stored,
    save: async (value: Conversation) => {
      if (fail) throw new Error("disk");
      stored = value;
    },
  };
  const service = new ConversationService(repository);
  fail = true;
  await expect(
    service.delete(stored.id, { owners: ["a", "b"], forgetDerivedData: true }),
  ).rejects.toThrow("disk");
  expect(stored.deletedAt).toBeUndefined();
  expect(stored.pendingPluginCleanup).toBeUndefined();
  fail = false;
  await service.delete(stored.id, {
    owners: ["a", "b"],
    forgetDerivedData: true,
  });
  const reopened = new ConversationService(repository);
  expect(await reopened.pendingPluginCleanups()).toEqual([
    {
      sessionId: "s",
      projectId: "p",
      owners: ["a", "b"],
      forgetDerivedData: true,
    },
  ]);
  fail = true;
  await expect(
    reopened.acknowledgePluginCleanup(stored.id, "a"),
  ).rejects.toThrow("disk");
  fail = false;
  await reopened.acknowledgePluginCleanup(stored.id, "a");
  expect((await reopened.pendingPluginCleanups())[0]?.owners).toEqual(["b"]);
  await reopened.acknowledgePluginCleanup(stored.id, "b");
  expect(await reopened.pendingPluginCleanups()).toEqual([]);
  expect(await reopened.get(stored.id)).toBeNull();
});
