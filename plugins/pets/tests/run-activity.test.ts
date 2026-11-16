import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { RunEvent } from "@yomni/contracts/run-execution";
import { kernelFixture } from "./kernel.ts";

const until = async (check: () => boolean) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 3000) assert.fail("Pet activity did not settle");
    await setTimeout(10);
  }
};
test("actual pet owner observes optional Runs across late enable, concurrent work and provider restart through data updates", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-pet-activity-"));
  const { PluginRuntime, builtSource } = await kernelFixture(root);
  const enabled = new Set(["yomni.pets"]),
    updates: unknown[] = [];
  let closed = 0;
  const messages = new Set<(value: unknown) => void>();
  const runtime = new PluginRuntime(
    [
      {
        context: () => ({
          desktopWindows: {
            open: async () => ({
              update: async (data: unknown) => {
                updates.push(data);
                if (data && typeof data === "object" && "version" in data)
                  for (const listener of messages) listener({ type: "ready" });
              },
              close: async () => {
                closed++;
              },
              onMessage: (listener: (value: unknown) => void) => {
                messages.add(listener);
                return () => messages.delete(listener);
              },
            }),
          },
        }),
      },
    ],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  const listeners = new Set<(event: RunEvent) => void>();
  let snapshots: unknown[] = [];
  const permission = {
    id: "yomni.runs.read",
    title: "Read runs",
    description: "Read run activity",
    scope: "global" as const,
  };
  runtime.add(await builtSource("pets"));
  runtime.add({
    manifest: {
      id: "yomni.runs",
      name: "Runs protocol",
      apiVersion: 1,
      version: "1",
      main: "test",
      permissions: [permission.id],
      contributions: ["permissions"],
      declarations: { provides: { permissions: [permission] } },
      provides: {
        "yomni.runs.query": { contract: "yomni.runs.query", apiVersion: 1 },
      },
    },
    load: async () => ({
      activate: async () => ({
        permissions: [permission],
        services: {
          "yomni.runs.query": {
            contract: "yomni.runs.query",
            apiVersion: 1,
            methods: {
              list: {
                requiredPermissions: [permission.id],
                call: async () => snapshots,
              },
            },
            events: {
              event: {
                requiredPermissions: [permission.id],
                subscribe(emit) {
                  listeners.add(emit);
                  return () => listeners.delete(emit);
                },
              },
            },
          },
        },
      }),
    }),
  });
  const activity = () =>
    (updates.at(-1) as { activity?: string } | undefined)?.activity;
  const emit = (type: string, runId: string, extra = {}) => {
    for (const listener of listeners)
      listener({ type, runId, sessionId: "session", ...extra } as RunEvent);
  };
  try {
    await runtime.reconcile(enabled);
    assert.equal(runtime.available("yomni.pets"), true);
    assert.equal(runtime.available("yomni.runs"), false);
    await runtime.commands.executeBound(
      "yomni.pets",
      "yomni.pets.show",
      {},
      { sessionId: "", runId: "", signal: new AbortController().signal },
      { id: "settings", sessionId: "", locale: "en" },
      ["yomni.pets.show"],
    );
    assert.equal(activity(), "idle");
    snapshots = [
      { runId: "a", status: "running", awaitingInput: ["question"] },
    ];
    enabled.add("yomni.runs");
    await runtime.reconcile(enabled);
    await until(() => activity() === "waiting");
    emit("run.started", "b");
    emit("run.input.wait", "a", { waiting: false, toolCallId: "question" });
    await until(() => activity() === "running");
    emit("run.completed", "b");
    emit("run.failed", "a", { message: "private error details" });
    await until(() => activity() === "failed");
    assert.deepEqual(updates.at(-1), { activity: "failed" });
    enabled.delete("yomni.runs");
    await runtime.reconcile(enabled);
    await until(() => activity() === "idle");
    assert.equal(runtime.available("yomni.pets"), true);
    snapshots = [{ runId: "c", status: "running" }];
    enabled.add("yomni.runs");
    await runtime.reconcile(enabled);
    await until(() => activity() === "running");
    emit("run.completed", "c");
    await until(() => activity() === "review");
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(listeners.size, 0);
  assert.equal(closed, 1);
});
