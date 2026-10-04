import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import type { PluginSchedulingApi, ToolContext } from "@modera/plugin-sdk";
import { CanvasStore } from "../src/store";
import { ensureNativeCanvas } from "../src/native-canvases";
import { NativeRoleTasks } from "../src/native-role-tasks";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "canvas-role-start-")), path = join(directory, "canvas.json");
  const controller = new AbortController();
  onTestFinished(async () => { controller.abort(); await rm(directory, { recursive: true, force: true }); });
  const store = new CanvasStore(path); await store.initialize();
  const canvas = await store.update(state => ensureNativeCanvas(state, "p"));
  const selection = { profileId: "profile", model: "default", reasoningEffort: "medium" as const };
  const roles = vi.fn(async () => [{ id: "worker", name: "Worker", description: "Implementation", enabled: true, prompt: "PRIVATE_ROLE_POLICY", selection: { ...selection, model: "role-model" } }]);
  const target = vi.fn(async () => ({ projectId: "p", sessionId: "", selection }));
  const prepare = vi.fn(async () => ({ projectId: "p", sessionId: "native", selection }));
  const startRole = vi.fn(async () => ({ runId: "run" }));
  const inspect = vi.fn(async () => ({ busy: false, outcome: "completed", runId: "run" }));
  const transcript = vi.fn(async () => ({ sessionId: "native", omittedMessages: 0, messages: [{ id: "question", role: "user" as const, text: "Private task body" }], run: { startMessageId: "question", status: "running" as const } }));
  const runtime = { target, prepare, startRole, inspect } as unknown as PluginSchedulingApi;
  const create = (selectedStore = store) => new NativeRoleTasks(selectedStore, runtime, roles, transcript, vi.fn());
  const context = { projectId: "p", sessionId: "", runId: "ui", signal: controller.signal } as ToolContext;
  const input = { workspaceKey: canvas.id, roleId: "worker", content: "Private task body", selection };
  return { path, store, canvas, roles, target, prepare, startRole, inspect, transcript, create, context, input };
}

test("role startup records native identities and uses the existing host role pipeline", async () => {
  const f = await fixture();
  expect(await f.create().catalog(f.context)).toEqual([{ id: "worker", name: "Worker", description: "Implementation" }]);
  expect(await f.create().start(f.input, f.context)).toEqual({ sessionId: "native", runId: "run", messageId: "question" });
  expect(f.target).toHaveBeenCalledWith("p", "", { ...f.input.selection, model: "role-model" });
  expect(f.prepare).toHaveBeenCalledWith(expect.anything(), "Private task body", true, expect.objectContaining({ workbenchId: "modera.canvas.workbench", conversationMode: "native" }));
  expect(f.startRole).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "native" }), expect.objectContaining({ id: "worker", prompt: "PRIVATE_ROLE_POLICY" }), f.input.content, expect.any(AbortSignal), { workflowTools: ["ask_user_question"] });
  const restarted = new CanvasStore(f.path); await restarted.initialize();
  expect((await restarted.read()).nativeCanvases?.[0]?.sessionIds).toEqual(["native"]);
  expect((await restarted.read()).roleStartups?.[0]?.startup).toMatchObject({ roleName: "Worker", state: "started", runId: "run", messageId: "question" });
  const encoded = await readFile(f.path, "utf8");
  expect(encoded).not.toContain("Private task body"); expect(encoded).not.toContain("PRIVATE_ROLE_POLICY");
});

test("missing native receipt preserves startup identity after restart and never retries execution", async () => {
  const f = await fixture();
  f.transcript.mockRejectedValue(new Error("History receipt unavailable"));
  await expect(f.create().start(f.input, f.context)).rejects.toThrow("receipt unavailable");
  const restarted = new CanvasStore(f.path); await restarted.initialize();
  expect((await restarted.read()).roleStartups?.[0]?.startup).toMatchObject({ state: "attention", runId: "run", target: { sessionId: "native" } });
  await expect(f.create(restarted).start(f.input, f.context)).rejects.toThrow("Review the previous");
  expect(f.startRole).toHaveBeenCalledTimes(1);
});

test("the startup deadline does not cancel a role after its native receipt returns", async () => {
  const f = await fixture(), deadline = new AbortController();
  await f.create().start(f.input, { ...f.context, signal: deadline.signal });
  const executionSignal = (f.startRole.mock.calls as unknown as Array<unknown[]>)[0]![3] as AbortSignal;
  expect(executionSignal.aborted).toBe(false);
  deadline.abort(new Error("Startup deadline"));
  expect(executionSignal.aborted).toBe(false);
});

test("an active native conversation prevents role allocation", async () => {
  const f = await fixture();
  await f.store.update(state => { state.nativeCanvases![0]!.sessionIds.push("existing"); });
  await expect(f.create().start(f.input, f.context)).rejects.toThrow("current conversation");
  expect(f.prepare).not.toHaveBeenCalled(); expect(f.startRole).not.toHaveBeenCalled();
});

test("native role startup forwards attachment identities without storing file or task contents", async () => {
  const f = await fixture();
  const attachmentIds = ["12222222-2222-4222-8222-222222222222"];
  await f.create().start({ ...f.input, attachmentIds }, f.context);
  expect(f.startRole).toHaveBeenCalledWith(expect.anything(), expect.anything(), f.input.content, expect.any(AbortSignal), { workflowTools: ["ask_user_question"], attachmentIds });
  expect(await readFile(f.path, "utf8")).not.toContain(attachmentIds[0]);
});

test("recovery reconciles an exact started receipt without allocating or executing again", async () => {
  const f = await fixture();
  f.transcript.mockRejectedValueOnce(new Error("Receipt temporarily unavailable"));
  await expect(f.create().start(f.input, f.context)).rejects.toThrow("unavailable");
  await f.create().recover(f.canvas.id, f.context);
  expect((await f.store.read()).roleStartups?.[0]?.startup).toMatchObject({ state: "started", messageId: "question", runId: "run" });
  expect(f.startRole).toHaveBeenCalledTimes(1); expect(f.prepare).toHaveBeenCalledTimes(1);
});

test("recovery refuses unknown startup and replaced native run identities", async () => {
  const f = await fixture();
  f.transcript.mockRejectedValueOnce(new Error("Receipt temporarily unavailable"));
  await expect(f.create().start(f.input, f.context)).rejects.toThrow();
  f.inspect.mockResolvedValue({ busy: false, outcome: "completed", runId: "another" });
  await expect(f.create().recover(f.canvas.id, f.context)).rejects.toThrow("run unavailable");
  await f.store.update(state => { delete state.roleStartups![0]!.startup.runId; });
  await expect(f.create().recover(f.canvas.id, f.context)).rejects.toThrow("receipt unavailable");
  expect(f.startRole).toHaveBeenCalledTimes(1);
});
