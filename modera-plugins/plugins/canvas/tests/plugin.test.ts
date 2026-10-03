import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import type { HistoryCommand, HistoryConversationCatalog, HistoryConversationPage, PluginContext, PluginUiContribution, ScheduledRunSnapshot, ToolContext } from "@modera/plugin-sdk";
import { activate } from "../src/index";
import { CanvasStore } from "../src/store";
import { CanvasEngine } from "../src/engine";
import { compileGraph } from "../src/graph";
import type { CanvasData } from "../src/types";
import { node } from "./fixtures";

const selection = { profileId: "profile", model: "test", reasoningEffort: "medium" as const };
async function setup() {
  const path = await mkdtemp(join(tmpdir(), "modera-canvas-")), controller = new AbortController();
  let runCount = 0;
  let snapshot: ScheduledRunSnapshot = { outcome: "running", text: "Partial answer", tools: [], waitingForInput: true };
  const runtime = {
    options: vi.fn(async () => ({ conversations: [], models: [{ profileId: "profile", name: "Fixture", models: ["test"] }] })),
    target: vi.fn(async (projectId, sessionId, selection) => ({ projectId, sessionId, selection })),
    prepare: vi.fn(async target => ({ ...target, sessionId: "session-" + ++runCount })),
    startRole: vi.fn(async () => ({ runId: ("run-" + runCount) as never })),
    inspect: vi.fn(async () => ({ busy: true, outcome: "running" as const, runId: "run-" + runCount })),
    snapshot: vi.fn(async () => structuredClone(snapshot)), stop: vi.fn(async () => { snapshot = { outcome: "cancelled", text: "", tools: [] }; }), capture: vi.fn(), start: vi.fn(),
  };
  const roles = [{ id: "explorer", name: "Explorer", prompt: "Read only", enabled: true }];
  const history = { execute: vi.fn(async (command: HistoryCommand): Promise<HistoryConversationCatalog | HistoryConversationPage> => {
    if (command.action === "conversations") return { conversations: [], nextCursor: null, historical: true };
    if (command.action !== "conversation") throw new Error("Unsupported fixture history action");
    return { sessionId: command.sessionId, title: "History", revision: "v1", historical: true, nextCursor: null,
      messages: [{ id: "u", role: "user", text: "Original question", createdAt: "now", offset: 0, nextOffset: null }, { id: "a", role: "assistant", text: "Original answer", createdAt: "now", offset: 0, nextOffset: null }] };
  }) };
  const host = { storagePath: path, signal: controller.signal, scopeSignal: () => controller.signal, scheduling: runtime, history,
    services: { "modera.subagents.roles": { call: vi.fn(async () => ({ roles })) } }, invalidateUi: vi.fn() };
  const contribution = await activate(host as unknown as PluginContext);
  const ui = contribution!.ui!.find(item => item.id === "modera.canvas.workbench") as PluginUiContribution;
  const context: ToolContext = { projectId: "project", sessionId: "", runId: "ui", signal: controller.signal };
  const request = { id: "modera.canvas.workbench", projectId: "project", sessionId: "", locale: "en" };
  const render = async (ctx = context) => (await ui.render(request, ctx)).data as CanvasData;
  const act = async (id: string, payload: unknown, ctx = context) => ui.act!({ id, value: JSON.stringify(payload) }, ctx, request);
  const store = new CanvasStore(join(path, "canvas.json"));
  onTestFinished(async () => { controller.abort(); await rm(path, { recursive: true, force: true }); });
  await act("create", { title: "Study" });
  const current = async () => (await render()).documents[0]!;
  const edit = async (id: string, input: Record<string, unknown>) => { const document = await current(); await act(id, { canvasId: document.id, revision: document.revision, ...input }); };
  return { runtime, roles, history, host, controller, context, current, edit, act, render, store, contribution, path, setSnapshot: (value: ScheduledRunSnapshot) => { snapshot = value; } };
}

test("native layouts persist identity and position only, without replacing legacy documents", async () => {
  const s = await setup();
  const ui = s.contribution!.ui!.find(item => item.id === "modera.canvas.conversation")!;
  const request = { id: ui.id, sessionId: "native", projectId: "project", locale: "en" };
  const context = { ...s.context, sessionId: "native" };
  await ui.act!({ id: "positions", value: JSON.stringify([{ id: "user-message", x: 10, y: 20 }]) }, context, request);
  expect((await ui.render(request, context)).data).toEqual({ nativeConversation: true, positions: [{ id: "user-message", x: 10, y: 20 }] });
  await s.store.initialize();
  const saved = await s.store.read();
  expect(saved.documents).toHaveLength(1);
  expect(JSON.stringify(saved.nativeLayouts)).not.toContain("answer");
  await expect(ui.act!({ id: "positions", value: "[]" }, s.context, request)).rejects.toThrow("binding");
});

test("graph mutations persist, undo/redo preserve content, stale revisions and cross-project writes fail", async () => {
  const h = await setup();
  await h.edit("node", { node: node("a") });
  await h.edit("node", { node: node("b") });
  const before = await h.current();
  expect(before.undoDepth).toBe(2);
  expect(before).not.toHaveProperty("undo");
  expect(before).not.toHaveProperty("redo");
  await h.edit("edge", { edge: { id: "ab", source: "a", target: "b", kind: "structure", depth: "node", order: 0, excluded: false } });
  await expect(h.act("removeNode", { canvasId: before.id, revision: before.revision, nodeId: "a" })).rejects.toThrow("changed");
  await expect(h.act("rename", { canvasId: before.id, revision: (await h.current()).revision, title: "Hijack" }, { projectId: "other", sessionId: "", runId: "ui", signal: h.controller.signal })).rejects.toThrow("project");
  await h.edit("undo", {}); expect((await h.current()).edges).toEqual([]);
  await h.edit("redo", {}); expect((await h.current()).edges).toHaveLength(1);
  await h.store.initialize(); expect((await h.store.read()).documents[0]?.edges).toHaveLength(1);
  await expect(h.edit("edge", { edge: { id: "ba", source: "b", target: "a", kind: "structure", depth: "node", order: 0, excluded: false } })).rejects.toThrow("cycle");
  expect((await h.current()).edges).toHaveLength(1);
});

test("generation binds a fresh native role conversation, renders live waits, records natural answers and refuses duplicates", async () => {
  const h = await setup();
  await h.edit("settings", { roleId: "explorer", selection });
  await h.edit("node", { node: node("a") }); await h.edit("fork", { node: node("b", { answer: "" }), parentIds: ["a"] });
  await h.edit("focus", { nodeId: "b" });
  const data = await h.render(), before = await h.current(), preview = data.previews.b!;
  await h.edit("generate", { nodeId: "b", hash: preview.hash });
  expect(h.runtime.prepare).toHaveBeenCalledWith(expect.anything(), "b", true, expect.objectContaining({ conversationMode: "native", workbenchId: "modera.canvas.workbench" }));
  expect(h.runtime.startRole).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "session-1" }), h.roles[0], "Question b", expect.any(AbortSignal), { workflowTools: ["ask_user_question"], context: preview.context });
  await expect(h.edit("generate", { nodeId: "b", hash: preview.hash })).rejects.toThrow("finish");
  await h.act("refresh", {});
  expect((await h.current()).runs[0]).toMatchObject({ waitingForInput: true, text: "Partial answer" });
  await h.edit("display", { nodeId: "b", collapsed: true });
  const collapsed = await h.current();
  expect(collapsed.nodes.find(node => node.id === "b")?.collapsed).toBe(true);
  expect(compileGraph(collapsed, "b").hash).toBe(preview.hash);
  expect(collapsed.undoDepth).toBe(before.undoDepth);
  h.setSnapshot({ outcome: "completed", text: "A natural conversational answer.", tools: [] });
  await h.act("refresh", {});
  const completed = await h.current();
  expect((await h.render()).focusedNode).toMatchObject({ answer: "A natural conversational answer.", generatedHash: preview.hash });
  expect(completed.runs[0]?.target?.sessionId).toBe("session-1");
  await h.edit("generate", { nodeId: "b", hash: preview.hash });
  expect((await h.current()).runs[0]?.target?.sessionId).toBe("session-2");
  expect(before.nodes[1]?.answer).toBe("");
});

test("changed previews and missing models never start runs; stopping affects the bound run only", async () => {
  const h = await setup(); await h.edit("node", { node: node("q") });
  await h.edit("focus", { nodeId: "q" });
  const preview = (await h.render()).previews.q!;
  await expect(h.edit("generate", { nodeId: "q", hash: preview.hash })).rejects.toThrow("model");
  await h.edit("settings", { roleId: "explorer", selection });
  await h.edit("node", { node: node("q", { body: "Changed" }) });
  await expect(h.edit("generate", { nodeId: "q", hash: preview.hash })).rejects.toThrow("changed");
  await h.edit("generate", { nodeId: "q", hash: (await h.render()).previews.q!.hash });
  await h.edit("stop", {});
  expect(h.runtime.stop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "session-1" }), "run-1");
  expect((await h.current()).runs[0]?.state).toBe("cancelled");
});

test("history is imported as sourced question/answer data once, without altering its original session", async () => {
  const h = await setup();
  const sessionId = "11111111-1111-4111-8111-111111111111";
  await h.edit("importHistory", { sessionId });
  await h.edit("focus", { nodeId: (await h.current()).nodes[0]!.id });
  expect((await h.render()).focusedNode).toMatchObject({ body: "Original question", answer: "Original answer", origin: { sessionId, messageIds: ["u", "a"], revision: "v1" } });
  await expect(h.edit("importHistory", { sessionId })).rejects.toThrow("already imported");
  expect(h.history.execute.mock.calls.every(([command]) => command.action === "conversation")).toBe(true);
});

test("restart recovers allocated-but-unstarted work without automatically executing it", async () => {
  const h = await setup();
  await h.store.initialize();
  await h.store.update(state => { state.documents[0]!.runs.push({ id: "pending", nodeId: "q", graphHash: "a".repeat(64), input: { version: 1, revision: "r", sources: [] }, prompt: "question", roleId: "explorer", roleName: "Explorer", state: "starting", text: "", tools: [], startedAt: 0,
    target: { projectId: "project", sessionId: "prepared", selection } }); });
  const restarted = new CanvasStore(join(h.path, "canvas.json")); await restarted.initialize();
  h.runtime.inspect.mockResolvedValueOnce({ busy: false, outcome: "unknown" } as never);
  const engine = new CanvasEngine(restarted, h.runtime, async () => h.roles, () => h.controller.signal, () => {});
  await engine.recover();
  expect((await restarted.read()).documents[0]?.runs[0]?.state).toBe("interrupted");
  expect(h.runtime.startRole).not.toHaveBeenCalled();
});

test("views select one canvas and source, while paged export preserves full text and rejects revision changes", async () => {
  const h = await setup();
  const body = "Long source\n" + "x".repeat(35000);
  await h.edit("node", { node: node("source", { kind: "material", body }) });
  await h.edit("node", { node: node("question") });
  for (let index = 0; index < 3; index++) await h.edit("node", { node: node(`unconnected-${index}`, { kind: "material", body }) });
  await h.edit("edge", { edge: { id: "ref", source: "source", target: "question", kind: "reference", depth: "node", order: 0, excluded: false } });
  const first = await h.current();
  expect(first.nodes[0]!.body.length).toBe(1200);
  expect((await h.render()).previews).toEqual({});
  await h.edit("focus", { nodeId: "source" });
  expect((await h.render()).focusedNode?.body).toBe(body);
  await h.edit("focus", { nodeId: "question" });
  expect(Object.keys((await h.render()).previews)).toEqual(["question"]);
  expect((await h.render()).previews.question?.context.sources[0]?.text).toBe(body);
  const parts: string[] = [];
  let offset = 0;
  do {
    await h.act("export", { canvasId: first.id, revision: first.revision, offset });
    const part = (await h.render()).exportPart!;
    expect(part.text.length).toBeLessThanOrEqual(100000);
    parts.push(part.text);
    if (part.nextOffset === null) break;
    offset = part.nextOffset;
  } while (true);
  expect(JSON.parse(parts.join("")).graph.nodes[0].body).toBe(body);
  expect(parts.length).toBeGreaterThan(1);
  await h.edit("rename", { title: "Renamed" });
  await expect(h.act("export", { canvasId: first.id, revision: first.revision, offset: 0 })).rejects.toThrow("changed");
  await h.act("create", { title: "Second" });
  const second = await h.current();
  expect(second.title).toBe("Second");
  expect((await h.render()).documents).toHaveLength(1);
  expect((await h.render()).canvases).toHaveLength(2);
  await h.act("select", { canvasId: first.id });
  expect((await h.current()).title).toBe("Renamed");
  expect((await h.render()).focusedNode).toBeUndefined();
  await expect(h.act("focus", { canvasId: first.id, nodeId: "missing" })).rejects.toThrow("unavailable");
});

test("observation failures do not starve another canvas and a vanished conversation interrupts only its run", async () => {
  const h = await setup();
  async function startQuestion(id: string) {
    await h.edit("settings", { roleId: "explorer", selection });
    await h.edit("node", { node: node(id) });
    await h.edit("focus", { nodeId: id });
    await h.edit("generate", { nodeId: id, hash: (await h.render()).previews[id]!.hash });
  }
  await startQuestion("first");
  await h.act("create", { title: "Second canvas" });
  await startQuestion("second");
  h.runtime.snapshot.mockRejectedValueOnce(new Error("Transient transport error"));
  h.runtime.snapshot.mockResolvedValueOnce({ outcome: "completed", text: "Second answer", tools: [], truncated: true });
  await h.act("refresh", {});
  await h.store.initialize();
  let state = await h.store.read();
  expect(state.documents[0]?.runs[0]).toMatchObject({ state: "running", error: "Execution observation failed: Error: Transient transport error" });
  expect(state.documents[1]?.runs[0]?.state).toBe("completed");
  expect(state.documents[1]?.nodes[0]).toMatchObject({ answer: "Second answer", answerTruncated: true });
  await h.act("refresh", {});
  await h.store.initialize();
  expect((await h.store.read()).documents[0]?.runs[0]?.error).toBeUndefined();
  h.runtime.snapshot.mockRejectedValueOnce(Object.assign(new Error("Gone"), { code: "NOT_FOUND" }));
  await h.act("refresh", {}); await h.store.initialize(); state = await h.store.read();
  expect(state.documents[0]?.runs[0]?.state).toBe("interrupted");
  expect(state.documents[1]?.runs[0]?.state).toBe("completed");
  expect(h.runtime.startRole).toHaveBeenCalledTimes(2);
});

test("deleted sessions preserve historical copies but remove their context eligibility and execution wait", async () => {
  const h = await setup();
  const sessionId = "11111111-1111-4111-8111-111111111111";
  await h.edit("importHistory", { sessionId });
  await h.edit("settings", { roleId: "explorer", selection });
  const imported = (await h.current()).nodes[0]!;
  await h.edit("focus", { nodeId: imported.id });
  await h.edit("generate", { nodeId: imported.id, hash: (await h.render()).previews[imported.id]!.hash });
  await h.act("refresh", {});
  await h.contribution!.sessionDeleted!({ projectId: "project", sessionId: "session-1" } as never, h.context.signal);
  expect((await h.current()).runs[0]).toMatchObject({ state: "interrupted", waitingForInput: false });
  const beforeDelete = await h.current();
  await h.contribution!.sessionDeleted!({ projectId: "project", sessionId } as never, h.context.signal);
  expect((await h.current()).revision).toBe(beforeDelete.revision + 1);
  await expect(h.act("node", { canvasId: beforeDelete.id, revision: beforeDelete.revision, node: imported })).rejects.toThrow("changed");
  await h.edit("focus", { nodeId: imported.id });
  expect((await h.render()).focusedNode).toMatchObject({ body: "Original question", answer: "Original answer", excluded: true });
  await expect(h.edit("generate", { nodeId: imported.id, hash: (await h.render()).previews[imported.id]!.hash })).rejects.toThrow("unavailable");
});

test("paged history assembles exact message parts and keeps tool exchanges as excluded historical facts", async () => {
  const h = await setup(), sessionId = "11111111-1111-4111-8111-111111111111";
  const page = { sessionId, title: "History", revision: "v1", historical: true as const };
  h.history.execute.mockResolvedValueOnce({ ...page, nextCursor: "second-page", messages: [{ id: "u", role: "user", text: "Original", createdAt: "now", offset: 0, nextOffset: 8 }] });
  h.history.execute.mockResolvedValueOnce({ ...page, nextCursor: null, messages: [
    { id: "u", role: "user", text: " question", createdAt: "now", offset: 8, nextOffset: null },
    { id: "call", role: "assistant", text: "Historical search", createdAt: "now", offset: 0, nextOffset: null, tools: [{ id: "tool-id", name: "search", input: { query: "Evidence" } }] },
    { id: "tool", role: "tool", toolCallId: "tool-id", text: "Historical result", createdAt: "now", offset: 0, nextOffset: null },
    { id: "a", role: "assistant", text: "Final answer", createdAt: "now", offset: 0, nextOffset: null },
  ] });
  await h.edit("importHistory", { sessionId });
  const document = await h.current();
  expect(document.nodes[0]).toMatchObject({ body: "Original question", answer: "Final answer" });
  expect(document.nodes.slice(1)).toMatchObject([{ kind: "material", excluded: true }, { kind: "material", excluded: true }]);
  expect(document.nodes[1]?.body).toContain("Historical tool search (tool-id)");
  expect(document.nodes[2]?.title).toBe("Tool result: tool-id");
  expect(h.history.execute).toHaveBeenLastCalledWith({ action: "conversation", sessionId, cursor: "second-page" }, expect.anything());
});
