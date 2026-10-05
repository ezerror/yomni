import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import type { PluginContext, ToolContext, HistoryConversationPage } from "@modera/plugin-sdk";
import { activate } from "../src/index";
import { CanvasStore } from "../src/store";
import { randomUUID } from "node:crypto";

async function setup(withRoles = false) {
  const path = await mkdtemp(join(tmpdir(), "modera-project-canvas-"));
  const controller = new AbortController();
  onTestFinished(async () => { controller.abort(); await rm(path, { recursive: true, force: true }); });
  const records = new Map<string, { projectId: string; messages: { id: string; role: "user" | "assistant"; text: string }[] }>([
    ["one", { projectId: "p", messages: [{ id: "u1", role: "user", text: "First question" }, { id: "a1", role: "assistant", text: "Original answer" }] }],
    ["two", { projectId: "p", messages: [{ id: "u2", role: "user", text: "Branch question" }] }],
  ]);
  const history = { execute: vi.fn(async (command, context): Promise<HistoryConversationPage> => {
    const record = records.get(command.sessionId);
    if (!record || record.projectId !== context.projectId) throw new Error("History source unavailable");
    return { sessionId: command.sessionId, title: command.sessionId, revision: "v1", messages: record.messages.map(message => ({ ...message, createdAt: "now", offset: 0, nextOffset: null })), nextCursor: null, historical: true };
  }) };
  const selection = { profileId: "profile", model: "model", reasoningEffort: "medium" as const };
  const scheduling = { startRole: vi.fn(async () => {
    records.set("role-session", { projectId: "p", messages: [{ id: "role-question", role: "user", text: "Implement task" }] });
    return { runId: "role-run" };
  }), ...(withRoles ? {
    target: vi.fn(async () => ({ projectId: "p", sessionId: "", selection })),
    prepare: vi.fn(async () => ({ projectId: "p", sessionId: "role-session", selection })),
    inspect: vi.fn(async () => ({ busy: false, outcome: "completed" })),
  } : {}) };
  if (withRoles) {
    const original = history.execute.getMockImplementation()!;
    history.execute.mockImplementation(async (command, context) => ({ ...await original(command, context), ...(command.sessionId === "role-session" ? { run: { status: "running" as const, startMessageId: "role-question" } } : {}) }));
  }
  const roleCatalog = vi.fn(async () => ({ roles: [{ id: "worker", name: "Worker", description: "Implementation", enabled: true, prompt: "Private policy" }, { id: "off", name: "Disabled", description: "Hidden", enabled: false, prompt: "Hidden policy" }] }));
  const host = { storagePath: path, history, scheduling, signal: controller.signal, invalidateUi: vi.fn(), ...(withRoles ? { services: { "modera.subagents.roles": { call: roleCatalog } } } : {}) } as unknown as PluginContext;
  const module = await activate(host), ui = module!.ui![0]!;
  const context = { projectId: "p", sessionId: "", runId: "ui", signal: controller.signal } as ToolContext;
  const render = (sessionId = "", projectId = "p") => ui.render({ id: ui.id, projectId, sessionId, locale: "en" }, { ...context, projectId, sessionId });
  return { path, host, module, ui, render, context, records, history, scheduling, roleCatalog, selection };
}

test("public draft actions persist independent multi-source graph metadata without execution", async () => {
  const f = await setup(), initial = await f.render("one"), canvasId = (initial.data as any).canvasId;
  await f.render("two");
  const draftId = randomUUID();
  const input = { canvasId, draftId, x: 430, y: 520, sources: [{ source: "one:u1", depth: "full", excluded: false }] };
  expect(f.ui.actions).toEqual(expect.arrayContaining(["drafts.create", "drafts.patch", "drafts.cancel"]));
  await f.ui.act!({ id: "drafts.create", value: JSON.stringify(input) }, f.context);
  await f.ui.act!({ id: "drafts.create", value: JSON.stringify(input) }, f.context);
  await f.ui.act!({ id: "drafts.patch", value: JSON.stringify({ canvasId, draftId, revision: 0, sources: [...input.sources, { source: "two:u2", depth: "node", excluded: true }] }) }, f.context);
  const view = (await f.render()).data as any;
  expect(view.drafts).toEqual([{ id: draftId, x: 430, y: 520, revision: 1, sources: [...input.sources, { source: "two:u2", depth: "node", excluded: true }] }]);
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  expect((await reopened.read()).nativeCanvases![0]!.drafts).toEqual(view.drafts);
  expect(f.records.size).toBe(2);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
  await f.ui.act!({ id: "drafts.cancel", value: JSON.stringify({ canvasId, draftId, revision: 1 }) }, f.context);
  await expect(f.ui.act!({ id: "drafts.create", value: JSON.stringify(input) }, f.context)).rejects.toThrow("cancelled");
  const cancelled = new CanvasStore(join(f.path, "canvas.json")); await cancelled.initialize();
  expect((await cancelled.read()).nativeCanvases![0]!.cancelledDraftIds).toEqual([draftId]);
});

test("draft actions reject stale graphs, foreign projects and inactive canvases", async () => {
  const f = await setup(), initial = await f.render("one"), canvasId = (initial.data as any).canvasId;
  const draftId = randomUUID(), input = { canvasId, draftId, x: 0, y: 0, sources: [{ source: "one:u1", depth: "full", excluded: false }] };
  await expect(f.ui.act!({ id: "drafts.create", value: JSON.stringify(input) }, { ...f.context, projectId: "foreign" })).rejects.toThrow("Active canvas");
  await expect(f.ui.act!({ id: "drafts.create", value: JSON.stringify({ ...input, sources: [{ source: "two:u2", depth: "full", excluded: false }] }) }, f.context)).rejects.toThrow("source unavailable");
  await f.ui.act!({ id: "drafts.create", value: JSON.stringify(input) }, f.context);
  const patch = { canvasId, draftId, revision: 0, x: 900 };
  await f.ui.act!({ id: "drafts.patch", value: JSON.stringify(patch) }, f.context);
  await expect(f.ui.act!({ id: "drafts.patch", value: JSON.stringify(patch) }, f.context)).rejects.toThrow("Draft changed");
  await f.ui.act!({ id: "canvas.create", value: JSON.stringify({ title: "Other" }) }, f.context);
  await expect(f.ui.act!({ id: "drafts.patch", value: JSON.stringify({ ...patch, revision: 1 }) }, f.context)).rejects.toThrow("Active canvas");
  await f.ui.act!({ id: "canvas.select", value: JSON.stringify({ canvasId }) }, f.context);
  expect(((await f.render()).data as any).drafts[0].x).toBe(900);
});

test("draft creation rechecks active canvas after asynchronous history reads", async () => {
  const f = await setup(), initial = await f.render("one"), canvasId = (initial.data as any).canvasId;
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementationOnce(async (command, context) => {
    await f.ui.act!({ id: "canvas.create", value: JSON.stringify({ title: "Switched during read" }) }, f.context);
    return read(command, context);
  });
  await expect(f.ui.act!({ id: "drafts.create", value: JSON.stringify({ canvasId, draftId: randomUUID(), x: 1, y: 2, sources: [{ source: "one:u1", depth: "full", excluded: false }] }) }, f.context)).rejects.toThrow("Canvas changed");
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  expect((await reopened.read()).nativeCanvases!.every(canvas => !canvas.drafts?.length)).toBe(true);
});

test("draft context resolves multi-source original evidence without opening a conversation", async () => {
  const f = await setup(), initial = await f.render("one"), canvasId = (initial.data as any).canvasId;
  await f.render("two");
  const draftId = randomUUID();
  await f.ui.act!({ id: "drafts.create", value: JSON.stringify({ canvasId, draftId, x: 0, y: 0, sources: [{ source: "one:u1", depth: "node", excluded: false }, { source: "two:u2", depth: "node", excluded: true }] }) }, f.context);
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  const request = { resourceId: JSON.stringify({ canvasId, draftId, revision: 0 }) };
  const result = await provider.resolve!(request as never, f.context);
  expect(result.text).toContain("First question");
  expect(result.text).toContain("Original answer");
  expect(result.text).not.toContain("Branch question");
  expect(result.revision).toMatch(/^[0-9a-f]{64}$/);
  expect(await provider.resolve!(request as never, f.context)).toEqual(result);
  expect(f.records.size).toBe(2);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
  await expect(provider.resolve!(request as never, { ...f.context, projectId: "foreign" })).rejects.toThrow("Draft context changed");
  await f.ui.act!({ id: "drafts.patch", value: JSON.stringify({ canvasId, draftId, revision: 0, sources: [{ source: "one:u1", depth: "node", excluded: false }, { source: "two:u2", depth: "node", excluded: false }] }) }, f.context);
  await expect(provider.resolve!(request as never, f.context)).rejects.toThrow("Draft context changed");
  const updated = { resourceId: JSON.stringify({ canvasId, draftId, revision: 1 }) };
  expect((await provider.resolve!(updated as never, f.context)).text).toContain("Branch question");
  await f.ui.act!({ id: "drafts.cancel", value: JSON.stringify({ canvasId, draftId, revision: 1 }) }, f.context);
  await expect(provider.resolve!(updated as never, f.context)).rejects.toThrow("Draft context changed");
});

test("draft context refuses a canvas switch during history resolution", async () => {
  const f = await setup(), initial = await f.render("one"), canvasId = (initial.data as any).canvasId, draftId = randomUUID();
  await f.ui.act!({ id: "drafts.create", value: JSON.stringify({ canvasId, draftId, x: 0, y: 0, sources: [{ source: "one:u1", depth: "full", excluded: false }] }) }, f.context);
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementationOnce(async (command, context) => {
    await f.ui.act!({ id: "canvas.create", value: JSON.stringify({ title: "Other" }) }, f.context);
    return read(command, context);
  });
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  await expect(provider.resolve!({ resourceId: JSON.stringify({ canvasId, draftId, revision: 0 }) } as never, f.context)).rejects.toThrow("Draft context changed");
});

test("public workbench role hooks use the shared catalog and mount the real native session", async () => {
  const f = await setup(true), initial = await f.render();
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  expect(f.ui.conversationView?.roleTasks).toBe(true);
  expect(f.ui.requiredPermissions).toEqual(expect.arrayContaining(["runs.schedule", "runs.delegate"]));
  expect(await f.ui.roleTasks!.catalog(request, f.context)).toEqual([{ id: "worker", name: "Worker", description: "Implementation" }]);
  const receipt = await f.ui.roleTasks!.start({ workspaceKey: initial.conversationView!.workspaceKey!, roleId: "worker", content: "Implement task", selection: f.selection }, request, f.context);
  expect(receipt).toEqual({ sessionId: "role-session", runId: "role-run", messageId: "role-question" });
  expect(f.roleCatalog).toHaveBeenCalledWith("catalog", {}, { projectId: "p", signal: f.context.signal });
  expect(f.scheduling.startRole).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "role-session" }), expect.objectContaining({ prompt: "Private policy" }), "Implement task", expect.any(AbortSignal), { workflowTools: ["ask_user_question"] });
  const refreshed = await f.render();
  expect((refreshed.data as any).transcripts[0].sessionId).toBe("role-session");
  expect(JSON.stringify(refreshed)).not.toContain("Private policy");
});

test("canvas roles forward graph isolation and original input without modifying role policy", async () => {
  const f = await setup(true), initial = await f.render();
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  await f.ui.roleTasks!.start({ workspaceKey: initial.conversationView!.workspaceKey!, roleId: "worker", content: "Question\n\n[Context: parents]\nEvidence", selection: f.selection, ...{ contextMode: "compiled" as const, contextInput: "Question" } }, request, f.context);
  expect(f.scheduling.prepare).toHaveBeenCalledWith(expect.anything(), "Question", true, expect.objectContaining({ conversationMode: "native" }));
  expect(f.scheduling.startRole).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ prompt: "Private policy" }), "Question\n\n[Context: parents]\nEvidence", expect.any(AbortSignal), { workflowTools: ["ask_user_question"], contextMode: "compiled", contextInput: "Question" });
});
test("completed answers receive display-only summaries bound to their native revision", async () => {
  const f = await setup(); await f.render("one");
  const answer = "The original introduction describes the topic without making a conclusion. ".repeat(5) + "Therefore selected evidence must remain separate from unrelated history. The native conversation retains the full original response for verification.";
  f.records.get("one")!.messages[1]!.text = answer;
  const generate = vi.fn(async () => JSON.stringify({ topic: "Context", takeaway: "Keep selected context isolated.", reason: "The original conversation is preserved.", evidence: [5, 6] }));
  const event = { projectId: "p", sessionId: "one", runId: "run", outcome: "completed" as const, messages: f.records.get("one")!.messages };
  await f.module!.runCompleted!(event, { signal: f.context.signal, generate });
  await f.module!.runCompleted!(event, { signal: f.context.signal, generate });
  expect(generate).toHaveBeenCalledTimes(1);
  const view = (await f.render()).data as any;
  expect(view.nodeSummaries[0].summary).toMatchObject({ kind: "generated", takeaway: "Keep selected context isolated." });
  expect(view.nodeSummaries[0].summary.abstract).toContain("Therefore selected evidence");
  const reference = (await f.render()).conversationView!.followupContexts![0]!.reference;
  const resolved = await f.module!.composer![0]!.resolve!({ locale: "en", query: "", resourceId: reference.resourceId }, f.context);
  expect(resolved.text).toContain(answer);
  expect(resolved.text).not.toContain("Keep selected context isolated.");
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  expect((await reopened.read()).nodeSummaries).toHaveLength(1);
  f.records.get("one")!.messages[1]!.text = answer.replace("Therefore", "Otherwise");
  expect(((await f.render()).data as any).nodeSummaries[0].summary.kind).toBe("extractive");
  await f.module!.sessionDeleted!({ projectId: "p", sessionId: "one", forgetDerivedData: true }, f.context.signal);
  expect((await reopened.read()).nodeSummaries).toHaveLength(1);
  const cleared = new CanvasStore(join(f.path, "canvas.json")); await cleared.initialize();
  expect((await cleared.read()).nodeSummaries).toHaveLength(0);
});

test("summary generation cannot publish stale or failed evidence and invalid output falls back", async () => {
  const f = await setup(); await f.render("one");
  const answer = "This original sentence describes an authoritative piece of evidence. ".repeat(8);
  f.records.get("one")!.messages[1]!.text = answer;
  const event = { projectId: "p", sessionId: "one", runId: "run", outcome: "completed" as const, messages: f.records.get("one")!.messages.map(message => ({ ...message })) };
  const output = JSON.stringify({ topic: "Evidence", takeaway: "Verified source.", reason: "Original evidence is retained.", evidence: [0, 1, 2] });
  const generate = vi.fn(async () => { f.records.get("one")!.messages[1]!.text = answer.replace("original", "modified"); return output; });
  await f.module!.runCompleted!(event, { signal: f.context.signal, generate });
  const saved = new CanvasStore(join(f.path, "canvas.json")); await saved.initialize();
  expect((await saved.read()).nodeSummaries ?? []).toEqual([]);
  await f.module!.runCompleted!({ ...event, outcome: "failed" }, { signal: f.context.signal, generate });
  expect(generate).toHaveBeenCalledTimes(1);
  const broken = vi.fn(async () => "not valid JSON");
  await f.module!.runCompleted!(event, { signal: f.context.signal, generate: broken });
  expect(((await f.render()).data as any).nodeSummaries[0].summary.kind).toBe("extractive");
});

test("summary cancellation and canvas archival prevent background publication", async () => {
  const f = await setup(); const view = await f.render("one");
  const answer = "This original sentence describes an authoritative piece of evidence. ".repeat(8);
  f.records.get("one")!.messages[1]!.text = answer;
  const event = { projectId: "p", sessionId: "one", runId: "run", outcome: "completed" as const, messages: f.records.get("one")!.messages };
  const controller = new AbortController();
  await expect(f.module!.runCompleted!(event, { signal: controller.signal, generate: async () => { controller.abort(); throw new Error("Cancelled"); } })).rejects.toThrow();
  await f.module!.runCompleted!(event, { signal: f.context.signal, generate: async () => {
    await f.ui.act!({ id: "canvas.archive", value: JSON.stringify({ canvasId: view.conversationView!.workspaceKey, archived: true }) }, f.context, { id: f.ui.id, projectId: "p", sessionId: "one", locale: "en" });
    return JSON.stringify({ topic: "Evidence", takeaway: "Verified source.", reason: "Original evidence is retained.", evidence: [0, 1, 2] });
  } });
  const saved = new CanvasStore(join(f.path, "canvas.json")); await saved.initialize();
  expect((await saved.read()).nodeSummaries ?? []).toEqual([]);
});

test("has one project workbench and no conversation-topbar entry or separate executor", async () => {
  const fixture = await setup();
  expect(fixture.module!.ui).toHaveLength(1);
  expect(fixture.ui.id).toBe("modera.canvas.workbench");
  expect(fixture.ui.conversationView?.placement).toBe("workbench");
  expect(fixture.ui.conversationView?.materials).toBe(true);
  await fixture.render(); await fixture.render("one");
  expect(fixture.scheduling.startRole).not.toHaveBeenCalled();
});

test("mounting native sessions shares identities across canvases without copying history or executing", async () => {
  const f = await setup(), first = (await f.render("one")).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  expect(f.ui.conversationView?.sessionMountAction).toBe("sessions.mount");
  const before = JSON.stringify([...f.records]);
  await act("canvas.create", { title: "Mounted" });
  const second = (await f.render()).data as any;
  await act("sessions.mount", { canvasId: second.canvasId, sessionIds: ["one", "two"] });
  await act("sessions.mount", { canvasId: second.canvasId, sessionIds: ["one"] });
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  const state = await reopened.read();
  expect(state.nativeCanvases?.find(canvas => canvas.id === first.canvasId)?.sessionIds).toEqual(["one"]);
  expect(state.nativeCanvases?.find(canvas => canvas.id === second.canvasId)?.sessionIds).toEqual(["one", "two"]);
  expect(JSON.stringify(state)).not.toContain("Original answer");
  expect(JSON.stringify([...f.records])).toBe(before);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("mount failures reject the whole batch and cannot cross project boundaries", async () => {
  const f = await setup(), initial = (await f.render()).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const mount = (sessionIds: string[], context = f.context) => f.ui.act!({ id: "sessions.mount", value: JSON.stringify({ canvasId: initial.canvasId, sessionIds }) }, context, request);
  await expect(mount(["one", "missing"])).rejects.toThrow("source unavailable");
  await expect(mount(["one", "one"])).rejects.toThrow("Duplicate");
  await expect(mount(["one"], { ...f.context, projectId: "other" })).rejects.toThrow("this project");
  const controller = new AbortController(); controller.abort();
  await expect(mount(["one"], { ...f.context, signal: controller.signal })).rejects.toThrow();
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  expect((await reopened.read()).nativeCanvases?.[0]?.sessionIds).toEqual([]);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("mounting a branch includes its native ancestors and rejects ancestry cycles", async () => {
  const f = await setup(), initial = (await f.render()).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const original = f.history.execute.getMockImplementation()!;
  let cycle = false;
  f.history.execute.mockImplementation(async (command, context) => ({ ...await original(command, context), ...(command.sessionId === "two" ? { branchedFrom: { sessionId: "one", messageId: "u1", inheritedUserMessageIds: [] } } : cycle ? { branchedFrom: { sessionId: "two", messageId: "u2", inheritedUserMessageIds: [] } } : {}) }));
  const mount = () => f.ui.act!({ id: "sessions.mount", value: JSON.stringify({ canvasId: initial.canvasId, sessionIds: ["two"] }) }, f.context, request);
  await mount();
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  expect((await reopened.read()).nativeCanvases?.[0]?.sessionIds).toEqual(["one", "two"]);
  cycle = true;
  await expect(mount()).rejects.toThrow("cycle");
  const refreshed = new CanvasStore(join(f.path, "canvas.json")); await refreshed.initialize();
  expect((await refreshed.read()).nativeCanvases?.[0]?.sessionIds).toEqual(["one", "two"]);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("mount rejects membership changed while reading without overwriting the newer conversation", async () => {
  const f = await setup(), initial = (await f.render()).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const original = f.history.execute.getMockImplementation()!;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.history.execute.mockImplementation(async (command, context) => {
    if (command.sessionId === "one") { entered(); await gate; }
    return original(command, context);
  });
  const operation = f.ui.act!({ id: "sessions.mount", value: JSON.stringify({ canvasId: initial.canvasId, sessionIds: ["one"] }) }, f.context, request);
  const rejected = expect(operation).rejects.toThrow("Canvas changed");
  try { await started; await f.render("two"); } finally { release(); }
  await rejected;
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  expect((await reopened.read()).nativeCanvases?.[0]?.sessionIds).toEqual(["two"]);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("switching canvases during a mount keeps the fixed target and does not redirect membership", async () => {
  const f = await setup(), initial = (await f.render()).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const original = f.history.execute.getMockImplementation()!;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.history.execute.mockImplementation(async (command, context) => { entered(); await gate; return original(command, context); });
  const operation = f.ui.act!({ id: "sessions.mount", value: JSON.stringify({ canvasId: initial.canvasId, sessionIds: ["one"] }) }, f.context, request);
  let next: any;
  try {
    await started;
    await f.ui.act!({ id: "canvas.create", value: JSON.stringify({ title: "Switched" }) }, f.context, request);
    next = (await f.render()).data;
  } finally { release(); }
  await operation;
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  const state = await reopened.read();
  expect(state.nativeCanvases?.find(canvas => canvas.id === initial.canvasId)?.sessionIds).toEqual(["one"]);
  expect(state.nativeCanvases?.find(canvas => canvas.id === next.canvasId)?.sessionIds).toEqual([]);
  expect(state.activeCanvases?.[0]?.canvasId).toBe(next.canvasId);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("material provenance links persist exact native questions, deduplicate and remain canvas scoped", async () => {
  const f = await setup(), initial = (await f.render("one")).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "one", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  const attachmentId = "22222222-2222-4222-8222-222222222222", revision = "a".repeat(64);
  const readHistory = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => {
    if (command.action === "material") {
      if (command.attachmentId !== attachmentId || context.projectId !== "p") throw new Error("Material source unavailable");
      return { id: attachmentId, name: "Source.txt", mimeType: "text/plain", size: 10 } as never;
    }
    return readHistory(command, context);
  });
  await act("materials.add", { canvasId: initial.canvasId, attachmentIds: [attachmentId], x: 100, y: 200 });
  await act("materials.claim", { canvasId: initial.canvasId, attachmentId });
  const link = { canvasId: initial.canvasId, attachmentId, sessionId: "one", messageId: "u1", revision };
  await act("materials.link", link); await act("materials.link", link);
  expect(((await f.render("one")).data as any).materialSources).toEqual([{ attachmentId, sessionId: "one", messageId: "u1", revision }]);
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  expect((await reopened.read()).nativeCanvases?.[0]?.materialSources).toHaveLength(1);
  expect((await reopened.read()).nativeCanvases?.[0]?.materials?.[0]?.summary).toEqual({ state: "started", sessionId: "one", messageId: "u1" });
  expect((await reopened.read()).nativeCanvases?.[0]?.positions).toContainEqual({ id: "one:u1", x: 100, y: 430 });
  await expect(act("materials.link", { ...link, revision: "b".repeat(64) })).rejects.toThrow("revision conflict");
  await expect(act("materials.link", { ...link, messageId: "a1" })).rejects.toThrow("question unavailable");
  await expect(act("materials.link", { ...link, sessionId: "unknown" })).rejects.toThrow("source unavailable");
  const unowned = "33333333-3333-4333-8333-333333333333";
  await act("materials.add", { canvasId: initial.canvasId, attachmentIds: [unowned], x: 200, y: 200 });
  await expect(act("materials.link", { ...link, attachmentId: unowned })).rejects.toThrow("Material source unavailable");
  await act("canvas.create", { title: "Other" });
  await f.render("two");
  await expect(act("materials.link", { ...link, sessionId: "two", messageId: "u2" })).rejects.toThrow("another canvas");
  await act("sessions.mount", { canvasId: initial.canvasId, sessionIds: ["two"] });
  await act("materials.link", { ...link, sessionId: "two", messageId: "u2" });
  const shared = new CanvasStore(join(f.path, "canvas.json")); await shared.initialize();
  expect((await shared.read()).nativeCanvases?.find(canvas => canvas.id === initial.canvasId)?.materialSources).toHaveLength(2);
  await act("materials.remove", { canvasId: initial.canvasId, attachmentId });
  expect((await reopened.read()).nativeCanvases?.[0]?.materialSources).toHaveLength(1);
  const refreshed = new CanvasStore(join(f.path, "canvas.json")); await refreshed.initialize();
  expect((await refreshed.read()).nativeCanvases?.[0]?.materialSources).toEqual([]);
  expect(f.records.get("one")?.messages).toHaveLength(2);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("new material questions land below their source without overlapping or overwriting manual positions", async () => {
  const f = await setup(), initial = (await f.render()).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  const attachmentId = "22222222-2222-4222-8222-222222222222", revision = "a".repeat(64), canvasId = initial.canvasId;
  const readHistory = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => command.action === "material" ? { id: attachmentId, name: "Source.txt", mimeType: "text/plain", size: 10 } as never : readHistory(command, context));
  await act("materials.add", { canvasId, attachmentIds: [attachmentId], x: 100, y: 200 });
  const link = { canvasId, attachmentId, sessionId: "one", messageId: "u1", revision };
  await act("materials.link", link);
  await act("materials.link", { ...link, messageId: "u2", sessionId: "two" });
  expect(((await f.render()).data as any).positions).toEqual([{ id: "one:u1", x: 100, y: 430 }, { id: "two:u2", x: 530, y: 430 }]);
  await act("positions.scoped", { canvasId, value: [{ id: "one:u1", x: 900, y: 800 }] });
  await act("materials.link", link);
  expect(((await f.render()).data as any).positions).toEqual([{ id: "one:u1", x: 900, y: 800 }]);
});

test("registered display actions restore persisted layout without changing native sessions", async () => {
  const fixture = await setup();
  expect(fixture.ui.actions).toEqual(expect.arrayContaining(["display.undo", "display.redo"]));
  const initial = (await fixture.render("one")).data as any;
  const request = { id: fixture.ui.id, projectId: "p", sessionId: "one", locale: "en" };
  const act = (id: string, value: object) => fixture.ui.act!({ id, value: JSON.stringify(value) }, fixture.context, request);
  await act("positions.scoped", { canvasId: initial.canvasId, value: [{ id: "one:u1", x: 800, y: 600 }] });
  expect(((await fixture.render()).data as any).undoDepth).toBe(1);
  await act("display.undo", { canvasId: initial.canvasId });
  const undone = (await fixture.render()).data as any;
  expect(undone.positions).toEqual([]);
  expect(undone.redoDepth).toBe(1);
  await act("display.redo", { canvasId: initial.canvasId });
  expect(((await fixture.render()).data as any).positions).toEqual([{ id: "one:u1", x: 800, y: 600 }]);
  const saved = JSON.parse(await readFile(join(fixture.path, "canvas.json"), "utf8"));
  expect(saved.nativeCanvases[0].sessionIds).toEqual(["one"]);
  expect(saved.nativeCanvases[0].undoDisplay).toHaveLength(1);
  await expect(fixture.ui.act!({ id: "display.undo", value: JSON.stringify({ canvasId: initial.canvasId }) }, { ...fixture.context, projectId: "other" }, { ...request, projectId: "other" })).rejects.toThrow("this project");
});

test("failed source links preserve startup identity and recover without restarting native execution", async () => {
  const f = await setup(), initial = (await f.render()).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  const attachmentId = "22222222-2222-4222-8222-222222222222", canvasId = initial.canvasId;
  const source = { attachmentId, sessionId: "one", messageId: "u1", revision: "a".repeat(64) };
  const readHistory = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => command.action === "material" ? { id: attachmentId, name: "Source.txt", mimeType: "text/plain", size: 10 } as never : readHistory(command, context));
  await act("materials.add", { canvasId, attachmentIds: [attachmentId], x: 0, y: 0 });
  await act("materials.claim", { canvasId, attachmentId });
  await expect(act("materials.attention", { canvasId, attachmentId, error: "Link unavailable", source: { ...source, attachmentId: "33333333-3333-4333-8333-333333333333" } })).rejects.toThrow("identity mismatch");
  await expect(act("materials.attention", { canvasId, attachmentId, error: "Link unavailable", source: { ...source, messageId: "not-a-question" } })).rejects.toThrow("question unavailable");
  expect(((await f.render()).data as any).materials[0].summary.state).toBe("claimed");
  await act("materials.attention", { canvasId, attachmentId, error: "Link unavailable", source });
  await expect(act("materials.skip", { canvasId, attachmentId })).rejects.toThrow("restore its source link first");
  await expect(act("materials.attention", { canvasId, attachmentId, error: "Replace recovery", source: { ...source, revision: "b".repeat(64) } })).rejects.toThrow("already pending");
  const restarted = await activate(f.host);
  expect(((await restarted!.ui![0]!.render(request, f.context)).data as any).materials[0].summary).toEqual({ state: "attention", error: "Link unavailable", source });
  await expect(act("materials.link", { canvasId, ...source, sessionId: "unknown" })).rejects.toThrow("unavailable");
  expect(((await f.render()).data as any).materials[0].summary.state).toBe("attention");
  await act("materials.link", { canvasId, ...source });
  await act("materials.link", { canvasId, ...source });
  const restored = (await f.render()).data as any;
  expect(restored.materials[0].summary).toEqual({ state: "started", sessionId: "one", messageId: "u1" });
  expect(restored.materialSources).toEqual([source]);
  expect(f.records.get("one")?.messages).toHaveLength(2);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("manual material turns preserve recoverable identity with automatic summaries disabled", async () => {
  const f = await setup(), initial = (await f.render()).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  const attachmentId = "22222222-2222-4222-8222-222222222222", canvasId = initial.canvasId;
  const source = { attachmentId, sessionId: "one", messageId: "u1", revision: "a".repeat(64) };
  const readHistory = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => command.action === "material" ? { id: attachmentId, name: "Source.txt", mimeType: "text/plain", size: 10 } as never : readHistory(command, context));
  await act("materials.auto", { canvasId, enabled: false });
  await act("materials.add", { canvasId, attachmentIds: [attachmentId], x: 0, y: 0 });
  await expect(act("materials.attention", { canvasId, attachmentId, error: "No startup receipt" })).rejects.toThrow("unavailable");
  await act("materials.attention", { canvasId, attachmentId, error: "Manual link failure", source });
  const restarted = await activate(f.host);
  expect(((await restarted!.ui![0]!.render(request, f.context)).data as any).materials[0].summary).toEqual({ state: "attention", error: "Manual link failure", source });
  await act("materials.link", { canvasId, ...source });
  const restored = (await f.render()).data as any;
  expect(restored.materials[0].summary).toEqual({ state: "started", sessionId: "one", messageId: "u1" });
  expect(restored.autoSummarize).toBe(false);
  expect(restored.materialSources).toEqual([source]);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("standalone materials make an empty canvas visible without creating sessions or copying file content", async () => {
  const f = await setup();
  const view = await f.render(), data = view.data as any;
  const ids = ["21f267b8-293d-4aa5-97ac-3b460485c983", "018e2264-2d1b-4cb7-b277-1e6132e800d1"];
  expect(f.ui.actions).toContain("materials.add");
  expect(f.ui.conversationView?.materialDropAction).toBe("materials.add");
  const action = { id: "materials.add", value: JSON.stringify({ canvasId: data.canvasId, attachmentIds: ids, x: 120, y: 210 }) };
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  await f.ui.act!(action, f.context, request);
  await f.ui.act!(action, f.context, request);
  const next = await f.render();
  expect(next.conversationView?.hasContent).toBe(true);
  expect((next.data as any).materials).toEqual([{ attachmentId: ids[0], x: 120, y: 210, summary: { state: "queued" } }, { attachmentId: ids[1], x: 460, y: 210, summary: { state: "queued" } }]);
  const restarted = await activate(f.host), restored = await restarted!.ui![0]!.render(request, f.context);
  expect((restored.data as any).materials).toEqual((next.data as any).materials);
  const saved = JSON.parse(await readFile(join(f.path, "canvas.json"), "utf8"));
  expect(saved.nativeCanvases[0].sessionIds).toEqual([]);
  expect(Object.keys(saved.nativeCanvases[0].materials[0]).sort()).toEqual(["attachmentId", "summary", "x", "y"]);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
  await expect(f.ui.act!(action, { ...f.context, projectId: "other" }, { ...request, projectId: "other" })).rejects.toThrow("this project");
  await f.ui.act!({ id: "canvas.create", value: JSON.stringify({ title: "Other canvas" }) }, f.context, request);
  await f.ui.act!(action, f.context, request);
  expect(((await f.render()).data as any).materials).toEqual([]);
  await f.ui.act!({ id: "canvas.select", value: JSON.stringify({ canvasId: data.canvasId }) }, f.context, request);
  expect(((await f.render()).data as any).materials).toHaveLength(2);
  for (const attachmentId of ids) await f.ui.act!({ id: "materials.remove", value: JSON.stringify({ canvasId: data.canvasId, attachmentId }) }, f.context, request);
  expect((await f.render()).conversationView?.hasContent).toBe(false);
  expect(((await f.render()).data as any).materials).toEqual([]);
});

test("automatic material summaries are opt-out, claimed once, and never restarted after reload", async () => {
  const f = await setup(), initial = (await f.render()).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  const canvasId = initial.canvasId;
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
  expect(initial.autoSummarize).toBe(true);
  await act("materials.auto", { canvasId, enabled: false });
  await act("materials.add", { canvasId, attachmentIds: [ids[0]], x: 0, y: 0 });
  await act("materials.auto", { canvasId, enabled: true });
  expect(((await f.render()).data as any).materials[0].summary).toBeUndefined();
  await act("materials.add", { canvasId, attachmentIds: ids.slice(1), x: 340, y: 0 });
  await act("materials.claim", { canvasId, attachmentId: ids[1] });
  await expect(act("materials.claim", { canvasId, attachmentId: ids[1] })).rejects.toThrow("not available");
  await expect(act("materials.claim", { canvasId, attachmentId: ids[2] })).rejects.toThrow("not available");
  await expect(act("materials.skip", { canvasId, attachmentId: ids[1] })).rejects.toThrow("already claimed");
  const restarted = await activate(f.host);
  const restored = (await restarted!.ui![0]!.render(request, f.context)).data as any;
  expect(restored.materials[1].summary).toEqual({ state: "claimed" });
  await act("materials.attention", { canvasId, attachmentId: ids[1], error: "Startup result uncertain" });
  await expect(act("materials.claim", { canvasId, attachmentId: ids[2] })).rejects.toThrow("not available");
  await act("materials.skip", { canvasId, attachmentId: ids[1] });
  await act("materials.auto", { canvasId, enabled: false });
  await expect(act("materials.claim", { canvasId, attachmentId: ids[2] })).rejects.toThrow("not available");
  await act("materials.auto", { canvasId, enabled: true });
  await act("canvas.create", { title: "Other" });
  await expect(act("materials.claim", { canvasId, attachmentId: ids[2] })).rejects.toThrow("not available");
  await act("canvas.select", { canvasId });
  await act("materials.claim", { canvasId, attachmentId: ids[2] });
  expect(((await f.render()).data as any).materials[1].summary).toBeUndefined();
  expect(((await f.render()).data as any).materials[2].summary).toEqual({ state: "claimed" });
  await expect(f.ui.act!({ id: "materials.claim", value: JSON.stringify({ canvasId, attachmentId: ids[2] }) }, { ...f.context, projectId: "other" }, { ...request, projectId: "other" })).rejects.toThrow("this project");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("native material metadata survives paginated history without becoming plugin-owned content", async () => {
  const fixture = await setup();
  const attachment = { id: "native-file", name: "Evidence.txt", mimeType: "text/plain", size: 25 };
  fixture.history.execute.mockImplementation(async command => ({ sessionId: "one", title: "one", revision: "v1", messages: [{ id: "u1", role: "user", text: command.cursor ? "question" : "First ", createdAt: "now", offset: command.cursor ? 6 : 0, nextOffset: command.cursor ? null : 6, ...(!command.cursor ? { attachments: [attachment] } : {}) }], nextCursor: command.cursor ? null : "page2", historical: true }));
  const data = (await fixture.render("one")).data as any;
  expect(data.transcripts[0].messages[0]).toMatchObject({ text: "First question", attachments: [attachment] });
  expect(await readFile(join(fixture.path, "canvas.json"), "utf8")).not.toContain("Evidence.txt");
  expect(fixture.scheduling.startRole).not.toHaveBeenCalled();
});

test("independent material mentions resolve native evidence, revisions and canvas membership without execution", async () => {
  const f = await setup();
  const data = (await f.render()).data as any;
  const attachmentId = "21f267b8-293d-4aa5-97ac-3b460485c983";
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  await f.ui.act!({ id: "materials.add", value: JSON.stringify({ canvasId: data.canvasId, attachmentIds: [attachmentId], x: 0, y: 0 }) }, f.context, request);
  let text = "Verified independent material.", revision = "a".repeat(64), truncated = false, returnedId = attachmentId;
  f.history.execute.mockImplementation(async command => {
    expect(command.action).toBe("material");
    expect(command.attachmentId).toBe(attachmentId);
    const attachment = { id: returnedId, name: "Evidence.txt", mimeType: "text/plain", size: 30 };
    return (command.mode === "metadata" ? attachment : { attachment, text, revision, truncated }) as unknown as HistoryConversationPage;
  });
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.materials")!;
  const found = await provider.search!({ locale: "en", query: "evidence" }, f.context);
  expect(found.items).toHaveLength(1);
  expect(found.items[0]!.title).toBe("Evidence.txt");
  expect(f.history.execute.mock.calls[0]![0].mode).toBe("metadata");
  const resource = { locale: "en", query: "", resourceId: found.items[0]!.id };
  const edits = await provider.execute!(resource, f.context);
  expect(edits[0]).toMatchObject({ type: "context", reference: { providerId: "modera.canvas.materials" } });
  const original = await provider.resolve!(resource, f.context);
  expect(Object.keys(original).sort()).toEqual(["revision", "text", "truncated"]);
  expect(original.text).toContain("Verified independent material.");
  expect(original.text).toContain(`Source revision: ${revision}`);
  revision = "b".repeat(64);
  expect((await provider.resolve!(resource, f.context)).revision).not.toBe(original.revision);
  await expect(provider.resolve!(resource, { ...f.context, projectId: "other" })).rejects.toThrow("this project canvas");
  truncated = true;
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("incomplete");
  truncated = false; text = " ";
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("incomplete");
  text = "x".repeat(40000);
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("budget");
  text = "valid"; returnedId = "018e2264-2d1b-4cb7-b277-1e6132e800d1";
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("incomplete");
  returnedId = attachmentId;
  await f.ui.act!({ id: "materials.remove", value: JSON.stringify({ canvasId: data.canvasId, attachmentId }) }, f.context, request);
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("unavailable");
  expect(await readFile(join(f.path, "canvas.json"), "utf8")).not.toContain("Verified independent");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("material mentions fit the public title limit and reject membership removed during extraction", async () => {
  const f = await setup(), data = (await f.render()).data as any;
  const attachmentId = "21f267b8-293d-4aa5-97ac-3b460485c983";
  const request = { id: f.ui.id, projectId: "p", sessionId: "", locale: "en" };
  await f.ui.act!({ id: "materials.add", value: JSON.stringify({ canvasId: data.canvasId, attachmentIds: [attachmentId], x: 0, y: 0 }) }, f.context, request);
  const attachment = { id: attachmentId, name: "x".repeat(250) + ".txt" };
  f.history.execute.mockImplementation(async command => (command.mode === "metadata" ? attachment : { attachment, text: "evidence", revision: "a".repeat(64), truncated: false }) as unknown as HistoryConversationPage);
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.materials")!;
  const found = await provider.search!({ locale: "en", query: "" }, f.context);
  expect(found.items[0]!.title).toHaveLength(200);
  const resource = { locale: "en", query: "", resourceId: found.items[0]!.id };
  expect((await provider.execute!(resource, f.context))[0]).toMatchObject({ reference: { title: attachment.name.slice(0, 200) } });
  f.history.execute.mockImplementationOnce(async () => {
    await f.ui.act!({ id: "materials.remove", value: JSON.stringify({ canvasId: data.canvasId, attachmentId }) }, f.context, request);
    return { attachment, text: "stale", revision: "a".repeat(64), truncated: false } as unknown as HistoryConversationPage;
  });
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("unavailable");
});

test("automatic linked follow-up retains a blocking reference when attachment evidence is unresolved", async () => {
  const fixture = await setup();
  Object.assign(fixture.records.get("one")!.messages[0]!, { attachments: [{ id: "native-file", name: "Evidence.pdf", mimeType: "application/pdf", size: 100 }] });
  await fixture.render("one");
  const data = (await fixture.render("two")).data as any;
  await fixture.ui.act!({ id: "references.set", value: JSON.stringify({ canvasId: data.canvasId, references: [{ source: "one:u1", target: "two:u2", depth: "node", excluded: false }] }) }, fixture.context, { id: fixture.ui.id, projectId: "p", sessionId: "two", locale: "en" });
  const view = await fixture.render("two");
  expect(view.conversationView!.followupContexts![0]!.reference.revision).toBe("unavailable");
  expect((view.data as any).warnings.join(" ")).toContain("file contents cannot be silently omitted");
  await expect(fixture.module!.composer![0]!.resolve!({ locale: "en", query: "", resourceId: JSON.stringify({ canvasId: data.canvasId, sessionId: "two", messageId: "u2" }) }, fixture.context)).rejects.toThrow("Native attachment context");
});

test("a continuation drop positions the next real child without creating a synthetic session or question", async () => {
  const fixture = await setup();
  const initial = (await fixture.render("one")).data as any;
  await fixture.ui.act!({ id: "continuation.stage", value: JSON.stringify({ canvasId: initial.canvasId, source: "one:u1", x: 900, y: 600 }) }, fixture.context, { id: fixture.ui.id, projectId: "p", sessionId: "one", locale: "en" });
  expect(((await fixture.render()).data as any).transcripts[0].messages).toHaveLength(2);
  fixture.records.get("one")!.messages.push({ id: "u-new", role: "user", text: "Real follow-up" });
  const next = (await fixture.render()).data as any;
  expect(next.positions).toContainEqual({ id: "one:u-new", x: 900, y: 600 });
  const saved = JSON.parse(await readFile(join(fixture.path, "canvas.json"), "utf8"));
  expect(saved.nativeCanvases[0].pendingContinuation).toBeUndefined();
});

test("canceling a continuation drop prevents later questions from consuming the abandoned position", async () => {
  const fixture = await setup();
  const data = (await fixture.render("one")).data as any;
  const request = { id: fixture.ui.id, projectId: "p", sessionId: "one", locale: "en" };
  await fixture.ui.act!({ id: "continuation.stage", value: JSON.stringify({ canvasId: data.canvasId, source: "one:u1", x: 900, y: 600 }) }, fixture.context, request);
  expect(((await fixture.render()).data as any).pendingContinuation).toBeDefined();
  await fixture.ui.act!({ id: "continuation.cancel", value: JSON.stringify({ canvasId: data.canvasId }) }, fixture.context, request);
  fixture.records.get("one")!.messages.push({ id: "u-new", role: "user", text: "Later question" });
  expect(((await fixture.render()).data as any).positions).toEqual([]);
});

test("node references resolve native evidence with revision changes and project scope enforcement", async () => {
  const fixture = await setup(); await fixture.render("one");
  const provider = fixture.module!.composer![0]!;
  const result = await provider.search!({ locale: "en", query: "First" }, fixture.context);
  expect(result.items).toHaveLength(1);
  const request = { locale: "en", query: "", resourceId: result.items[0]!.id };
  const edits = await provider.execute!(request, fixture.context);
  expect(edits[0]).toMatchObject({ type: "context", reference: { providerId: "modera.canvas.nodes" } });
  const original = await provider.resolve!(request, fixture.context);
  expect(Object.keys(original).sort()).toEqual(["revision", "text", "truncated"]);
  expect(original.text).toContain("Original answer");
  fixture.records.get("one")!.messages[1]!.text = "Changed evidence";
  expect((await provider.resolve!(request, fixture.context)).revision).not.toBe(original.revision);
  await expect(provider.resolve!(request, { ...fixture.context, projectId: "other" })).rejects.toThrow("this project");
  fixture.records.delete("one");
  await expect(provider.resolve!(request, fixture.context)).rejects.toThrow("unavailable");
});

test("unwired cross-session branches resolve the same ancestry as their follow-up reference", async () => {
  const f = await setup();
  const original = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => ({
    ...await original(command, context),
    ...(command.sessionId === "two" ? { branchedFrom: { sessionId: "one", messageId: "u1", inheritedUserMessageIds: [] } } : {}),
  }));
  await f.render("one");
  const view = await f.render("two");
  const contexts = view.conversationView!.followupContexts!;
  expect(contexts.map(item => [item.sessionId, item.messageId])).toEqual([["one", "u1"], ["two", "u2"]]);
  const reference = contexts.find(item => item.sessionId === "two")!.reference;
  const result = await f.module!.composer![0]!.resolve!({ locale: "en", query: "", resourceId: reference.resourceId }, f.context);
  expect(result.text).toContain("Original answer");
  expect(result.text).toContain("Branch question");
  expect(result.revision).toBe(reference.revision);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("persisted reference lines change resolved request context and exclusions change its revision", async () => {
  const fixture = await setup(); await fixture.render("one");
  const data = (await fixture.render("two")).data as any;
  const request = { id: fixture.ui.id, sessionId: "", projectId: "p", locale: "en" };
  const edge = { source: "one:u1", target: "two:u2", depth: "node", excluded: false };
  await fixture.ui.act!({ id: "references.set", value: JSON.stringify({ canvasId: data.canvasId, references: [edge] }) }, fixture.context, request);
  expect(((await fixture.render()).data as any).references).toEqual([edge]);
  expect((await fixture.render()).conversationView).toMatchObject({ followupContexts: [
    { sessionId: "one", messageId: "u1", reference: { providerId: "modera.canvas.nodes" } },
    { sessionId: "two", messageId: "u2", reference: { providerId: "modera.canvas.nodes" } },
  ] });
  const provider = fixture.module!.composer![0]!;
  const source = { locale: "en", query: "", resourceId: JSON.stringify({ canvasId: data.canvasId, sessionId: "two", messageId: "u2" }) };
  const included = await provider.resolve!(source, fixture.context);
  expect(included.text).toContain("Original answer");
  expect(included.text).toContain("Branch question");
  await fixture.ui.act!({ id: "references.set", value: JSON.stringify({ canvasId: data.canvasId, references: [{ ...edge, excluded: true }] }) }, fixture.context, request);
  const excluded = await provider.resolve!(source, fixture.context);
  expect(excluded.text).not.toContain("Original answer");
  expect(excluded.revision).not.toBe(included.revision);
});

test("reference undo and redo persist, restore compiler input, and remain canvas/project scoped", async () => {
  const f = await setup(); await f.render("one");
  const data = (await f.render("two")).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "two", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  const edge = { source: "one:u1", target: "two:u2", depth: "node", excluded: false };
  const source = { locale: "en", query: "", resourceId: JSON.stringify({ canvasId: data.canvasId, sessionId: "two", messageId: "u2" }) };
  const resolve = () => f.module!.composer![0]!.resolve!(source, f.context);
  await act("references.set", { canvasId: data.canvasId, references: [edge] });
  const included = await resolve();
  await act("references.set", { canvasId: data.canvasId, references: [] });
  await act("display.undo", { canvasId: data.canvasId });
  expect((await resolve()).revision).toBe(included.revision);
  expect((await resolve()).text).toContain("Original answer");
  await act("display.redo", { canvasId: data.canvasId });
  expect((await resolve()).text).not.toContain("Original answer");
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  const canvas = (await reopened.read()).nativeCanvases!.find(item => item.id === data.canvasId)!;
  expect(canvas.undoDisplay!.at(-1)!.references).toEqual([edge]);
  expect(canvas.sessionIds).toEqual(["one", "two"]);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
  await expect(f.ui.act!({ id: "display.undo", value: JSON.stringify({ canvasId: data.canvasId }) }, { ...f.context, projectId: "other" }, { ...request, projectId: "other" })).rejects.toThrow("this project");
});

test("reference restore rejects missing sources without consuming its history", async () => {
  const f = await setup(); await f.render("one");
  const data = (await f.render("two")).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "two", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  await act("references.set", { canvasId: data.canvasId, references: [{ source: "one:u1", target: "two:u2", depth: "full", excluded: false }] });
  await act("references.set", { canvasId: data.canvasId, references: [] });
  const saved = await readFile(join(f.path, "canvas.json"), "utf8");
  f.records.delete("one");
  await expect(act("display.undo", { canvasId: data.canvasId })).rejects.toThrow("unavailable");
  expect(await readFile(join(f.path, "canvas.json"), "utf8")).toBe(saved);
});

test("reference restore rejects concurrent layout changes without overwriting the newer edit", async () => {
  const f = await setup(); await f.render("one");
  const data = (await f.render("two")).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "two", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  await act("references.set", { canvasId: data.canvasId, references: [{ source: "one:u1", target: "two:u2", depth: "node", excluded: false }] });
  const original = f.history.execute.getMockImplementation()!;
  let changed = false;
  f.history.execute.mockImplementation(async (command, context) => {
    if (!changed) { changed = true; await act("positions.scoped", { canvasId: data.canvasId, value: [{ id: "one:u1", x: 30, y: 40 }] }); }
    return original(command, context);
  });
  await expect(act("display.undo", { canvasId: data.canvasId })).rejects.toThrow("Canvas changed");
  const latest = (await f.render()).data as any;
  expect(latest.references).toHaveLength(1);
  expect(latest.positions).toEqual([{ id: "one:u1", x: 30, y: 40 }]);
});

test.each(["starting", "running", "pause-requested", "paused"] as const)("reference edits and restore wait for %s native execution", async status => {
  const f = await setup(); await f.render("one");
  const data = (await f.render("two")).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "two", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  const edge = { source: "one:u1", target: "two:u2", depth: "node", excluded: false };
  await act("references.set", { canvasId: data.canvasId, references: [edge] });
  const original = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => ({ ...await original(command, context), run: { status, startMessageId: "u1" } }));
  const saved = await readFile(join(f.path, "canvas.json"), "utf8");
  await expect(act("display.undo", { canvasId: data.canvasId })).rejects.toThrow("Wait for native execution");
  await expect(act("references.set", { canvasId: data.canvasId, references: [] })).rejects.toThrow("Wait for native execution");
  expect(await readFile(join(f.path, "canvas.json"), "utf8")).toBe(saved);
});

test("reference restore validates new native structural edges and rejects a cycle atomically", async () => {
  const f = await setup(); await f.render("one");
  const data = (await f.render("two")).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "two", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  await act("references.set", { canvasId: data.canvasId, references: [{ source: "one:u1", target: "two:u2", depth: "node", excluded: false }] });
  await act("references.set", { canvasId: data.canvasId, references: [] });
  const original = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => ({ ...await original(command, context), ...(command.sessionId === "one" ? { branchedFrom: { sessionId: "two", messageId: "u2", inheritedUserMessageIds: [] } } : {}) }));
  const saved = await readFile(join(f.path, "canvas.json"), "utf8");
  await expect(act("display.undo", { canvasId: data.canvasId })).rejects.toThrow("cycle");
  expect(await readFile(join(f.path, "canvas.json"), "utf8")).toBe(saved);
});

test("missing connected evidence remains a blocking follow-up reference instead of silently dropping context", async () => {
  const fixture = await setup(); await fixture.render("one");
  const data = (await fixture.render("two")).data as any;
  await fixture.ui.act!({ id: "references.set", value: JSON.stringify({ canvasId: data.canvasId, references: [{ source: "one:u1", target: "two:u2", depth: "full", excluded: false }] }) }, fixture.context, { id: fixture.ui.id, sessionId: "", projectId: "p", locale: "en" });
  fixture.records.delete("one");
  const view = await fixture.render();
  expect(view.conversationView).toMatchObject({ followupContexts: [{ sessionId: "two", messageId: "u2", reference: { revision: "unavailable" } }] });
  expect((view.data as any).warnings.length).toBeGreaterThan(0);
  const context = view.conversationView!.followupContexts![0]!.reference;
  await expect(fixture.module!.composer![0]!.resolve!({ locale: "en", query: "", resourceId: context.resourceId }, fixture.context)).rejects.toThrow("unavailable");
});

test("canvas actions expose an independent catalog and stale selected sessions do not contaminate a new canvas", async () => {
  const fixture = await setup();
  const initial = (await fixture.render("one")).data as any;
  const act = (id: string, value: unknown) => fixture.ui.act!({ id, value: JSON.stringify(value) }, fixture.context, { id: fixture.ui.id, sessionId: "one", projectId: "p", locale: "en" });
  await act("canvas.create", { title: "Second topic" });
  const second = (await fixture.render("one")).data as any;
  expect(second.canvasId).not.toBe(initial.canvasId);
  expect(second.canvasTitle).toBe("Second topic");
  expect(second.transcripts).toEqual([]);
  expect(second.canvases).toHaveLength(2);
  await fixture.render("two");
  await act("canvas.select", { canvasId: initial.canvasId });
  expect(((await fixture.render("two")).data as any).transcripts.map((item: any) => item.sessionId)).toEqual(["one"]);
  await act("canvas.rename", { canvasId: initial.canvasId, title: "First topic" });
  expect(((await fixture.render()).data as any).canvasTitle).toBe("First topic");
  await expect(fixture.ui.act!({ id: "canvas.delete", value: JSON.stringify({ canvasId: initial.canvasId }) }, { ...fixture.context, projectId: "other" }, { id: fixture.ui.id, sessionId: "", projectId: "other", locale: "en" })).rejects.toThrow("this project");
  await act("canvas.archive", { canvasId: initial.canvasId, archived: true });
  expect(((await fixture.render()).data as any).canvasId).toBe(second.canvasId);
});
test("retains both real sessions in one project graph across selection and reopen", async () => {
  const fixture = await setup();
  await fixture.render("one");
  const second = await fixture.render("two");
  expect((second.data as any).transcripts.map((item: { sessionId: string }) => item.sessionId)).toEqual(["one", "two"]);
  const back = await fixture.render("one");
  expect((back.data as any).transcripts).toHaveLength(2);
  const reopened = await activate(fixture.host);
  const restored = await reopened!.ui![0]!.render({ id: fixture.ui.id, projectId: "p", sessionId: "", locale: "en" }, fixture.context);
  expect((restored.data as any).transcripts).toHaveLength(2);
  const disk = await readFile(join(fixture.path, "canvas.json"), "utf8");
  expect(disk).not.toContain("Original answer");
  expect(JSON.parse(disk).nativeCanvases[0].sessionIds).toEqual(["one", "two"]);
});
test("persists qualified positions without replacing other session identities", async () => {
  const fixture = await setup();
  await fixture.render("one"); await fixture.render("two");
  await fixture.ui.act!({ id: "positions", value: JSON.stringify([{ id: "one:u1", x: 12, y: 25 }, { id: "two:u2", x: 320, y: 310 }]) }, fixture.context, { id: fixture.ui.id, sessionId: "", projectId: "p", locale: "en" });
  const data = (await fixture.render()).data as any;
  expect(data.positions).toHaveLength(2);
  expect(data.transcripts).toHaveLength(2);
});

test("delayed display writes target their originating canvas, not the newly active canvas", async () => {
  const fixture = await setup();
  const original = (await fixture.render("one")).data as any;
  const request = { id: fixture.ui.id, sessionId: "", projectId: "p", locale: "en" };
  await fixture.ui.act!({ id: "canvas.create", value: JSON.stringify({ title: "New" }) }, fixture.context, request);
  await fixture.ui.act!({ id: "positions.scoped", value: JSON.stringify({ canvasId: original.canvasId, value: [{ id: "one:u1", x: 70, y: 90 }] }) }, fixture.context, request);
  await fixture.ui.act!({ id: "collapsed.scoped", value: JSON.stringify({ canvasId: original.canvasId, value: ["one:u1"] }) }, fixture.context, request);
  const current = (await fixture.render()).data as any;
  expect(current.positions).toEqual([]);
  expect(current.collapsedNodeIds).toEqual([]);
  await fixture.ui.act!({ id: "canvas.select", value: JSON.stringify({ canvasId: original.canvasId }) }, fixture.context, request);
  expect(((await fixture.render()).data as any).positions).toEqual([{ id: "one:u1", x: 70, y: 90 }]);
  expect(((await fixture.render()).data as any).collapsedNodeIds).toEqual(["one:u1"]);
});

test("restores scoped viewport across activation without leaking into another canvas", async () => {
  const fixture = await setup();
  const original = (await fixture.render("one")).data as any;
  const request = { id: fixture.ui.id, sessionId: "", projectId: "p", locale: "en" };
  const value = { x: 21, y: -37, zoom: 0.75 };
  await fixture.ui.act!({ id: "canvas.create", value: JSON.stringify({ title: "New" }) }, fixture.context, request);
  await fixture.ui.act!({ id: "viewport.scoped", value: JSON.stringify({ canvasId: original.canvasId, value }) }, fixture.context, request);
  expect(((await fixture.render()).data as any).viewport).toBeUndefined();
  await fixture.ui.act!({ id: "canvas.select", value: JSON.stringify({ canvasId: original.canvasId }) }, fixture.context, request);
  const reopened = await activate(fixture.host);
  expect((await reopened!.ui![0]!.render(request, fixture.context)).data).toMatchObject({ viewport: value });
  await expect(fixture.ui.act!({ id: "viewport.scoped", value: JSON.stringify({ canvasId: original.canvasId, value: { ...value, zoom: 0 } }) }, fixture.context, request)).rejects.toThrow();
  await expect(fixture.ui.act!({ id: "viewport.scoped", value: JSON.stringify({ canvasId: original.canvasId, value }) }, { ...fixture.context, projectId: "other" }, { ...request, projectId: "other" })).rejects.toThrow("Canvas not found");
});

test("persists folding as display state without copying native answers", async () => {
  const fixture = await setup();
  await fixture.render("one");
  await fixture.ui.act!({ id: "collapsed", value: JSON.stringify(["one:u1", "one:u1"]) }, fixture.context, { id: fixture.ui.id, sessionId: "", projectId: "p", locale: "en" });
  const reopened = await activate(fixture.host);
  const view = await reopened!.ui![0]!.render({ id: fixture.ui.id, sessionId: "", projectId: "p", locale: "en" }, fixture.context);
  expect((view.data as any).collapsedNodeIds).toEqual(["one:u1"]);
  expect(await readFile(join(fixture.path, "canvas.json"), "utf8")).not.toContain("Original answer");
});

test("reports empty canvas independently of conversation membership", async () => {
  const fixture = await setup();
  expect((await fixture.render() as any).conversationView).toMatchObject({ hasContent: false });
  expect((await fixture.render("one") as any).conversationView).toMatchObject({ hasContent: true });
  fixture.records.delete("one");
  expect((await fixture.render() as any).conversationView).toMatchObject({ hasContent: false });
});
test("deleted sources are visibly unavailable, not stale copied answers", async () => {
  const fixture = await setup();
  await fixture.render("one"); fixture.records.delete("one");
  const data = (await fixture.render()).data as any;
  expect(data.transcripts).toHaveLength(0);
  expect(data.warnings[0]).toContain("History source unavailable");
  expect(JSON.stringify(data)).not.toContain("Original answer");
});
test("projects keep independent maps and cannot read each other's histories", async () => {
  const fixture = await setup();
  await fixture.render("one");
  expect(((await fixture.render("", "other")).data as any).transcripts).toHaveLength(0);
  expect(((await fixture.render("one", "other")).data as any).warnings[0]).toContain("History source unavailable");
  expect(((await fixture.render()).data as any).transcripts).toHaveLength(1);
});
test("keeps old user layouts while promoting IDs into the project map", async () => {
  const fixture = await setup();
  const old = new CanvasStore(join(fixture.path, "canvas.json")); await old.initialize();
  await old.update(state => { state.nativeLayouts = [{ projectId: "p", sessionId: "one", positions: [{ id: "u1", x: 123, y: 234 }] }]; });
  const reopened = await activate(fixture.host);
  const view = await reopened!.ui![0]!.render({ id: fixture.ui.id, projectId: "p", sessionId: "one", locale: "en" }, { ...fixture.context, sessionId: "one" });
  expect((view.data as any).positions).toEqual([{ id: "one:u1", x: 123, y: 234 }]);
  expect(JSON.parse(await readFile(join(fixture.path, "canvas.json"), "utf8")).nativeLayouts).toHaveLength(1);
});
