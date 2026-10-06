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

test("follow-up staging preserves the exact historical source in the active canvas without a native branch or execution", async () => {
  const f = await setup();
  f.records.get("one")!.messages.push({ id: "later", role: "user", text: "Later question" });
  const canvasId = ((await f.render("one")).data as any).canvasId;
  expect(f.ui.conversationView!.draftStageAction).toBe("drafts.stage");
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  const draftId = randomUUID();
  await act("drafts.stage", { canvasId, draftId, sources: [{ sessionId: "one", messageId: "u1" }] });
  await act("drafts.stage", { canvasId, draftId, sources: [{ sessionId: "one", messageId: "u1" }] });
  const data = ((await f.render()).data as any);
  expect(data.canvasId).toBe(canvasId);
  expect(data.drafts).toEqual([{ id: draftId, revision: 0, x: 80, y: 960, sources: [{ source: "one:u1", depth: "full", excluded: false }] }]);
  expect(f.records.size).toBe(2);
  expect(f.records.get("one")!.messages).toHaveLength(3);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  const evidence = await provider.resolve!({ resourceId: JSON.stringify({ canvasId, draftId, revision: 0 }) } as never, f.context);
  expect(evidence.text).toContain("Original answer");
  expect(evidence.text).not.toContain("Later question");
  await expect(act("drafts.stage", { canvasId, draftId: randomUUID(), sources: [{ sessionId: "two", messageId: "u2" }] })).rejects.toThrow("no longer exists");
  await expect(act("drafts.stage", { canvasId, draftId: randomUUID(), sources: [{ sessionId: "one", messageId: "a1" }] })).rejects.toThrow("no longer exists");
});

test("follow-up staging captures independent node mentions and preserves manual root ownership without execution", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  await f.render("two");
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  const resourceId = JSON.stringify({ canvasId, sessionId: "two", messageId: "u2" });
  const body = await provider.resolve!({ resourceId } as never, f.context);
  const references = [{ providerId: provider.id, resourceId, revision: body.revision }];
  const draftId = randomUUID();
  await act("drafts.stage", { canvasId, draftId, sources: [{ sessionId: "one", messageId: "u1" }], references });
  const draft = ((await f.render()).data as any).drafts[0];
  expect(draft).toMatchObject({ id: draftId, revision: 1, sources: [{ source: "one:u1", depth: "full", excluded: false }, { source: "two:u2", depth: "full", excluded: false }], mentions: [{ source: "two:u2", ...references[0], introduced: true }] });
  const draftProvider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  const evidence = await draftProvider.resolve!({ resourceId: JSON.stringify({ canvasId, draftId, revision: 1 }) } as never, f.context);
  expect(evidence.text).toContain("First question");
  expect(evidence.text).toContain("Branch question");
  await act("drafts.references", { canvasId, draftId, revision: 1, references: [] });
  expect(((await f.render()).data as any).drafts[0].sources).toEqual([{ source: "one:u1", depth: "full", excluded: false }]);
  expect(f.records.size).toBe(2);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("follow-up staging captures a fixed standalone material together with its native source", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  const attachmentId = "33333333-3333-4333-8333-333333333333", revision = "a".repeat(64);
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => command.action === "material" ? ({ id: attachmentId, name: "Pinned.txt", attachment: { id: attachmentId, name: "Pinned.txt" }, text: "Independent material body", revision, truncated: false } as never) : read(command, context));
  await act("materials.auto", { canvasId, enabled: false });
  await act("materials.add", { canvasId, attachmentIds: [attachmentId], x: 0, y: 0 });
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.materials")!;
  const resourceId = JSON.stringify({ canvasId, attachmentId });
  const pin = await provider.resolve!({ resourceId } as never, f.context);
  const draftId = randomUUID();
  await act("drafts.stage", { canvasId, draftId, sources: [{ sessionId: "one", messageId: "u1" }], references: [{ providerId: provider.id, resourceId, revision: pin.revision }] });
  const draft = ((await f.render()).data as any).drafts[0];
  expect(draft).toMatchObject({ revision: 1, sources: [{ source: "one:u1", depth: "full", excluded: false }, { source: `standalone:${attachmentId}`, depth: "full", excluded: false }] });
  const draftProvider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  const evidence = await draftProvider.resolve!({ resourceId: JSON.stringify({ canvasId, draftId, revision: 1 }) } as never, f.context);
  expect(evidence.text).toContain("Original answer");
  expect(evidence.text).toContain("Independent material body");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("follow-up staging rejects stale, duplicate, foreign and running independent references atomically", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  await f.render("two");
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  const resourceId = JSON.stringify({ canvasId, sessionId: "two", messageId: "u2" });
  const pin = await provider.resolve!({ resourceId } as never, f.context);
  const reference = { providerId: provider.id, resourceId, revision: pin.revision };
  const input = { canvasId, draftId: randomUUID(), sources: [{ sessionId: "one", messageId: "u1" }] };
  await expect(act("drafts.stage", { ...input, references: [{ ...reference, revision: "0".repeat(64) }] })).rejects.toThrow("revision changed");
  await expect(act("drafts.stage", { ...input, references: [reference, reference] })).rejects.toThrow("Duplicate");
  await expect(act("drafts.stage", { ...input, references: [{ ...reference, providerId: "foreign.nodes" }] })).rejects.toThrow();
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => ({ ...await read(command, context), ...(command.sessionId === "two" ? { run: { status: "running", startMessageId: "u2" } } : {}) }));
  await expect(act("drafts.stage", { ...input, references: [reference] })).rejects.toThrow("Wait for");
  expect(((await f.render()).data as any).drafts).toEqual([]);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("follow-up staging reserves standalone materials and asymmetric draft widths while preserving repeat positions", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("materials.auto", { canvasId, enabled: false });
  await act("materials.add", { canvasId, attachmentIds: ["22222222-2222-4222-8222-222222222222"], x: 80, y: 520 });
  const obstacle = { canvasId, draftId: randomUUID(), x: 450, y: 700, sources: [] };
  await act("drafts.create", obstacle);
  const draftId = randomUUID(), input = { canvasId, draftId, sources: [{ sessionId: "one", messageId: "u1" }] };
  await act("drafts.stage", input);
  await act("drafts.stage", input);
  const data = (await f.render()).data as any;
  expect(data.drafts.find((item: { id: string }) => item.id === draftId)).toMatchObject({ x: 80, y: 1080, revision: 0 });
  expect(data.drafts.find((item: { id: string }) => item.id === obstacle.draftId)).toMatchObject({ x: 450, y: 700 });
  expect(data.materials[0]).toMatchObject({ x: 80, y: 520 });
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("follow-up staging rejects concurrent canvas changes and running sources without creating a draft", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  const value = { canvasId, draftId: randomUUID(), sources: [{ sessionId: "one", messageId: "u1" }] };
  await expect(f.ui.act!({ id: "drafts.stage", value: JSON.stringify(value) }, { ...f.context, projectId: "foreign" })).rejects.toThrow("Active canvas");
  const original = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementationOnce(async (command, context) => {
    await act("canvas.create", { title: "Switch during staging" });
    return original(command, context);
  });
  await expect(act("drafts.stage", value)).rejects.toThrow("Canvas changed");
  await act("canvas.select", { canvasId });
  f.history.execute.mockImplementation(async (command, context) => ({ ...await original(command, context), run: { status: "running", startMessageId: "u1" } }));
  await expect(act("drafts.stage", value)).rejects.toThrow("Wait for native execution");
  expect(((await f.render()).data as any).drafts).toEqual([]);
});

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

test("draft capture matches actual native text and retains original material revision across later changes", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId, draftId = randomUUID();
  const attachmentId = "22222222-2222-4222-8222-222222222222";
  let revision = "a".repeat(64);
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => command.action === "material" ? ({ id: attachmentId, name: "Source.txt", mimeType: "text/plain", size: 10, attachment: { id: attachmentId, name: "Source.txt" }, text: "Original material", revision, truncated: false } as never) : read(command, context));
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("materials.add", { canvasId, attachmentIds: [attachmentId], x: 0, y: 0 });
  await act("drafts.create", { canvasId, draftId, x: 420, y: 510, sources: [{ source: `standalone:${attachmentId}`, depth: "full", excluded: false }, { source: "one:u1", depth: "node", excluded: false }] });
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  const resourceId = JSON.stringify({ canvasId, draftId, revision: 0 });
  const evidence = await provider.resolve!({ resourceId } as never, f.context);
  expect((await f.render()).data).toMatchObject({ draftReceipts: [], materialSources: [] });
  f.records.set("generated", { projectId: "p", messages: [Object.assign({ id: "user", role: "user" as const, text: "Question\n\n[Context: Canvas draft context]\nWrong evidence" }, { inputText: "Question" })] });
  const receipt = { canvasId, draftId, revision: 0, sessionId: "generated", messageId: "user" };
  await expect(act("drafts.commit", receipt)).rejects.toThrow("does not match captured");
  f.records.get("generated")!.messages[0]!.text = `Question\n\n[Context: Canvas draft context]\n${evidence.text}`;
  revision = "b".repeat(64);
  await act("drafts.commit", receipt);
  await act("drafts.commit", receipt);
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  const canvas = (await reopened.read()).nativeCanvases![0]!;
  expect(canvas.contextCaptures).toEqual([]);
  expect(canvas.draftReceipts![0]!.context!.sources).toContainEqual({ source: `standalone:${attachmentId}`, kind: "material", revision: "a".repeat(64) });
  expect(canvas.draftReceipts![0]!.context!.sources.some(source => source.kind === "node" && source.source === "one:u1")).toBe(true);
  expect(canvas.materialSources).toEqual([{ attachmentId, sessionId: "generated", messageId: "user", revision: "a".repeat(64) }]);
  expect((await f.render()).data).toMatchObject({ materialDifferences: [{ attachmentId, target: "generated:user", generatedRevision: "a".repeat(64), currentRevision: revision, state: "changed" }] });
  expect((await f.render()).data).toMatchObject({ contextDifferences: [] });
  f.records.get("one")!.messages[1]!.text = "Changed original answer";
  expect(((await f.render()).data as any).contextDifferences).toEqual([expect.objectContaining({ source: "one:u1", target: "generated:user", reason: "content", state: "changed" })]);
  f.records.get("one")!.messages[1]!.text = "Original answer";
  await act("references.set", { canvasId, references: [] });
  expect(((await f.render()).data as any).contextDifferences).toEqual([expect.objectContaining({ target: "generated:user", reason: "topology", state: "changed", generatedRevision: canvas.draftReceipts![0]!.context!.topologyHash })]);
  const originalSource = f.records.get("one")!;
  f.records.delete("one");
  const unavailableSource = ((await f.render()).data as any).contextDifferences.find((difference: { source: string; reason: string }) => difference.source === "one:u1" && difference.reason === "content");
  expect(unavailableSource.state).toBe("unavailable");
  f.records.set("one", originalSource);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("generated materials flow through full native follow-ups and drafts with exact deduplication and exclusion", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  const attachmentId = "33333333-3333-4333-8333-333333333333", draftId = randomUUID();
  let revision = "a".repeat(64);
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => command.action === "material" ? ({ attachment: { id: attachmentId, name: "Evidence.txt" }, text: "INHERITED_MATERIAL_BODY", revision, truncated: false } as never) : read(command, context));
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("materials.auto", { canvasId, enabled: false });
  await act("materials.add", { canvasId, attachmentIds: [attachmentId], x: 0, y: 0 });
  await act("drafts.create", { canvasId, draftId, x: 420, y: 510, sources: [{ source: `standalone:${attachmentId}`, depth: "full", excluded: false }] });
  const draftProvider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  const initial = await draftProvider.resolve!({ resourceId: JSON.stringify({ canvasId, draftId, revision: 0 }) } as never, f.context);
  f.records.set("generated", { projectId: "p", messages: [Object.assign({ id: "user", role: "user" as const, text: `Summarize\n\n[Context: Canvas draft context]\n${initial.text}` }, { inputText: "Summarize" }), { id: "answer", role: "assistant", text: "Generated answer" }, { id: "next", role: "user", text: "Follow-up" }, { id: "next-answer", role: "assistant", text: "Follow-up answer" }] });
  await act("drafts.commit", { canvasId, draftId, revision: 0, sessionId: "generated", messageId: "user" });
  const node = f.module!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  const resourceId = JSON.stringify({ canvasId, sessionId: "generated", messageId: "next" });
  let body = await node.resolve!({ resourceId } as never, f.context);
  expect(body.text.split("INHERITED_MATERIAL_BODY")).toHaveLength(2);
  const reference = (await f.render()).conversationView!.followupContexts!.find(item => item.sessionId === "generated" && item.messageId === "next")!.reference;
  expect(reference.revision).toBe(body.revision);
  const parentId = JSON.stringify({ canvasId, sessionId: "generated", messageId: "user" });
  const parent = await node.resolve!({ resourceId: parentId } as never, f.context);
  expect(body.consumedReferences).toContainEqual({ providerId: node.id, resourceId: parentId, revision: parent.revision });
  await act("references.set", { canvasId, references: [{ source: "generated:user", target: "generated:next", depth: "node", excluded: false }] });
  f.history.execute.mockClear();
  body = await node.resolve!({ resourceId } as never, f.context);
  expect(body.text).not.toContain("INHERITED_MATERIAL_BODY");
  expect(body.consumedReferences).toBeUndefined();
  expect(f.history.execute.mock.calls.filter(([command]) => command.action === "material")).toHaveLength(0);
  await act("references.set", { canvasId, references: [] });
  const nextDraftId = randomUUID();
  await act("drafts.create", { canvasId, draftId: nextDraftId, x: 0, y: 1000, sources: [{ source: "generated:next", depth: "full", excluded: false }, { source: `standalone:${attachmentId}`, depth: "full", excluded: false }] });
  f.history.execute.mockClear();
  const combined = await draftProvider.resolve!({ resourceId: JSON.stringify({ canvasId, draftId: nextDraftId, revision: 0 }) } as never, f.context);
  expect(combined.text.split("INHERITED_MATERIAL_BODY")).toHaveLength(2);
  expect(f.history.execute.mock.calls.filter(([command]) => command.action === "material")).toHaveLength(1);
  const store = new CanvasStore(join(f.path, "canvas.json")); await store.initialize();
  const capture = (await store.read()).nativeCanvases![0]!.contextCaptures!.find(item => item.draftId === nextDraftId)!;
  expect(capture.sources.filter(source => source.kind === "material")).toEqual([{ source: `standalone:${attachmentId}`, kind: "material", revision }]);
  await act("drafts.patch", { canvasId, draftId: nextDraftId, revision: 0, sources: [{ source: "generated:next", depth: "full", excluded: false }, { source: `standalone:${attachmentId}`, depth: "full", excluded: true }] });
  f.history.execute.mockClear();
  const excluded = await draftProvider.resolve!({ resourceId: JSON.stringify({ canvasId, draftId: nextDraftId, revision: 1 }) } as never, f.context);
  expect(excluded.text).not.toContain("INHERITED_MATERIAL_BODY");
  expect(f.history.execute.mock.calls.filter(([command]) => command.action === "material")).toHaveLength(0);
  const originalRevision = (await node.resolve!({ resourceId } as never, f.context)).revision;
  revision = "b".repeat(64);
  expect((await node.resolve!({ resourceId } as never, f.context)).revision).not.toBe(originalRevision);
  await act("materials.remove", { canvasId, attachmentId });
  await expect(node.resolve!({ resourceId } as never, f.context)).rejects.toThrow("Material source unavailable");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("inherited material reading rejects graph changes before returning a node context", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  await f.render("two");
  const attachmentId = "33333333-3333-4333-8333-333333333333";
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("materials.auto", { canvasId, enabled: false });
  await act("materials.add", { canvasId, attachmentIds: [attachmentId], x: 0, y: 0 });
  const store = new CanvasStore(join(f.path, "canvas.json")); await store.initialize();
  await store.update(state => { state.nativeCanvases![0]!.draftReceipts = [{ draftId: randomUUID(), sessionId: "one", messageId: "u1", sources: [{ source: `standalone:${attachmentId}`, depth: "full", excluded: false }] }]; });
  const reopened = await activate(f.host);
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => {
    if (command.action !== "material") return read(command, context);
    await reopened!.ui![0]!.act!({ id: "references.set", value: JSON.stringify({ canvasId, references: [{ source: "one:u1", target: "two:u2", depth: "node", excluded: true }] }) }, f.context);
    return { attachment: { id: attachmentId, name: "Evidence.txt" }, text: "Captured material", revision: "a".repeat(64), truncated: false } as never;
  });
  const node = reopened!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  await expect(node.resolve!({ resourceId: JSON.stringify({ canvasId, sessionId: "one", messageId: "u1" }) } as never, f.context)).rejects.toThrow("Canvas context changed");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("inherited node context stops reading materials as soon as its combined prompt exceeds budget", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  const ids = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
  f.records.get("one")!.messages[0]!.text = "q".repeat(1000);
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("materials.auto", { canvasId, enabled: false });
  await act("materials.add", { canvasId, attachmentIds: ids, x: 0, y: 0 });
  const store = new CanvasStore(join(f.path, "canvas.json")); await store.initialize();
  await store.update(state => { state.nativeCanvases![0]!.draftReceipts = [{ draftId: randomUUID(), sessionId: "one", messageId: "u1", sources: ids.map(id => ({ source: `standalone:${id}`, depth: "full", excluded: false })) }]; });
  const reopened = await activate(f.host);
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => command.action === "material" ? ({ attachment: { id: command.attachmentId, name: "Evidence.txt" }, text: "x".repeat(39000), revision: "a".repeat(64), truncated: false } as never) : read(command, context));
  f.history.execute.mockClear();
  const node = reopened!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  await expect(node.resolve!({ resourceId: JSON.stringify({ canvasId, sessionId: "one", messageId: "u1" }) } as never, f.context)).rejects.toThrow("Node context exceeds budget");
  expect(f.history.execute.mock.calls.filter(([command]) => command.action === "material")).toHaveLength(1);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("draft receipts bind the exact native question and persist layout and sources", async () => {
  const f = await setup(), initial = await f.render("one"), canvasId = (initial.data as any).canvasId, draftId = randomUUID();
  const sources = [{ source: "one:u1", depth: "full", excluded: false }];
  await f.ui.act!({ id: "drafts.create", value: JSON.stringify({ canvasId, draftId, x: 420, y: 510, sources }) }, f.context);
  f.records.set("created", { projectId: "p", messages: [Object.assign({ id: "exact-question", role: "user" as const, text: "Original question\n\n[Context: graph]\nEvidence" }, { inputText: "Original question" })] });
  const input = { canvasId, draftId, revision: 0, sessionId: "created", messageId: "exact-question" };
  await expect(f.ui.act!({ id: "drafts.commit", value: JSON.stringify({ ...input, sessionId: "one", messageId: "u1" }) }, f.context)).rejects.toThrow("Exact compiled");
  await f.ui.act!({ id: "drafts.commit", value: JSON.stringify(input) }, f.context);
  await f.ui.act!({ id: "drafts.commit", value: JSON.stringify(input) }, f.context);
  const reopened = new CanvasStore(join(f.path, "canvas.json")); await reopened.initialize();
  const canvas = (await reopened.read()).nativeCanvases![0]!;
  expect(canvas.drafts).toEqual([]);
  expect(canvas.sessionIds).toEqual(["one", "created"]);
  expect(canvas.positions).toContainEqual({ id: "created:exact-question", x: 420, y: 510 });
  expect(canvas.references).toEqual([{ ...sources[0], target: "created:exact-question" }]);
  expect(canvas.draftReceipts).toEqual([{ draftId, sessionId: "created", messageId: "exact-question", sources }]);
  await expect(f.ui.act!({ id: "drafts.create", value: JSON.stringify({ canvasId, draftId, x: 420, y: 510, sources }) }, f.context)).rejects.toThrow("already submitted");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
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

test.each(["draft-source", "effective-reference"] as const)("draft compilation refuses %s edits during asynchronous history resolution", async edit => {
  const f = await setup(); await f.render("one");
  const canvasId = ((await f.render("two")).data as any).canvasId, draftId = randomUUID();
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("drafts.create", { canvasId, draftId, x: 0, y: 0, sources: [{ source: "two:u2", depth: "full", excluded: false }] });
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementationOnce(async (command, context) => {
    if (edit === "draft-source") await act("drafts.patch", { canvasId, draftId, revision: 0, sources: [{ source: "one:u1", depth: "node", excluded: false }] });
    else await act("references.set", { canvasId, references: [{ source: "one:u1", target: "two:u2", depth: "full", excluded: false }] });
    return read(command, context);
  });
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  await expect(provider.resolve!({ resourceId: JSON.stringify({ canvasId, draftId, revision: 0 }) } as never, f.context)).rejects.toThrow("Draft context changed");
  const saved = JSON.parse(await readFile(join(f.path, "canvas.json"), "utf8")).nativeCanvases.find((canvas: { id: string }) => canvas.id === canvasId);
  expect(saved.drafts).toHaveLength(1);
  expect(saved.drafts[0].revision).toBe(edit === "draft-source" ? 1 : 0);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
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
  let currentRevision = revision;
  const readHistory = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => {
    if (command.action === "material") {
      if (command.attachmentId !== attachmentId || context.projectId !== "p") throw new Error("Material source unavailable");
      return { id: attachmentId, name: "Source.txt", mimeType: "text/plain", size: 10, attachment: { id: attachmentId }, text: "Original source", revision: currentRevision, truncated: false } as never;
    }
    return readHistory(command, context);
  });
  await act("materials.add", { canvasId: initial.canvasId, attachmentIds: [attachmentId], x: 100, y: 200 });
  await act("materials.claim", { canvasId: initial.canvasId, attachmentId });
  const link = { canvasId: initial.canvasId, attachmentId, sessionId: "one", messageId: "u1", revision };
  await act("materials.link", link); await act("materials.link", link);
  expect(((await f.render("one")).data as any).materialSources).toEqual([{ attachmentId, sessionId: "one", messageId: "u1", revision }]);
  expect(((await f.render("one")).data as any).materialDifferences).toEqual([]);
  currentRevision = "b".repeat(64);
  expect(((await f.render("one")).data as any).materialDifferences).toEqual([{ attachmentId, target: "one:u1", generatedRevision: revision, currentRevision, state: "changed" }]);
  currentRevision = revision;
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
  expect((await refreshed.read()).nativeCanvases?.[0]?.materialSources).toHaveLength(2);
  await act("canvas.select", { canvasId: initial.canvasId });
  expect(((await f.render("one")).data as any).materialDifferences).toEqual([
    { attachmentId, target: "one:u1", generatedRevision: revision, state: "removed" },
    { attachmentId, target: "two:u2", generatedRevision: revision, state: "removed" },
  ]);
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
  const equivalentMaterial = await provider.execute!({ ...resource, resourceId: JSON.stringify({ attachmentId, canvasId: data.canvasId }, null, 2) }, f.context);
  expect(equivalentMaterial).toEqual(edits);
  const original = await provider.resolve!(resource, f.context);
  expect(Object.keys(original).sort()).toEqual(["revision", "text", "truncated"]);
  expect(original.text).toContain("Verified independent material.");
  expect(original.text).toContain(`Source revision: ${revision}`);
  const draftId = randomUUID();
  await f.ui.act!({ id: "drafts.create", value: JSON.stringify({ canvasId: data.canvasId, draftId, x: 10, y: 20, sources: [{ source: `standalone:${attachmentId}`, depth: "full", excluded: false }] }) }, f.context);
  const draftProvider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  const draftResource = { locale: "en", query: "", resourceId: JSON.stringify({ canvasId: data.canvasId, draftId, revision: 0 }) };
  const compiledMaterial = await draftProvider.resolve!(draftResource, f.context);
  expect(compiledMaterial.text).toContain("Verified independent material.");
  expect(compiledMaterial.text).toContain(`Source revision: ${revision}`);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
  revision = "b".repeat(64);
  expect((await draftProvider.resolve!(draftResource, f.context)).revision).not.toBe(compiledMaterial.revision);
  expect((await provider.resolve!(resource, f.context)).revision).not.toBe(original.revision);
  await expect(provider.resolve!(resource, { ...f.context, projectId: "other" })).rejects.toThrow("this project canvas");
  truncated = true;
  await expect(draftProvider.resolve!(draftResource, f.context)).rejects.toThrow("incomplete");
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("incomplete");
  truncated = false; text = " ";
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("incomplete");
  text = "x".repeat(40000);
  await expect(draftProvider.resolve!(draftResource, f.context)).rejects.toThrow("budget");
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("budget");
  text = "valid"; returnedId = "018e2264-2d1b-4cb7-b277-1e6132e800d1";
  await expect(draftProvider.resolve!(draftResource, f.context)).rejects.toThrow("incomplete");
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("incomplete");
  returnedId = attachmentId;
  await f.ui.act!({ id: "drafts.patch", value: JSON.stringify({ canvasId: data.canvasId, draftId, revision: 0, sources: [{ source: `standalone:${attachmentId}`, depth: "node", excluded: true }] }) }, f.context);
  const readsBeforeExcluded = f.history.execute.mock.calls.length;
  const excludedMaterial = await draftProvider.resolve!({ ...draftResource, resourceId: JSON.stringify({ canvasId: data.canvasId, draftId, revision: 1 }) }, f.context);
  expect(excludedMaterial.text).toBe("");
  expect(f.history.execute.mock.calls).toHaveLength(readsBeforeExcluded);
  await f.ui.act!({ id: "materials.remove", value: JSON.stringify({ canvasId: data.canvasId, attachmentId }) }, f.context, request);
  await expect(provider.resolve!(resource, f.context)).rejects.toThrow("unavailable");
  const excludedAfterRemoval = await draftProvider.resolve!({ ...draftResource, resourceId: JSON.stringify({ canvasId: data.canvasId, draftId, revision: 1 }) }, f.context);
  expect(excludedAfterRemoval.text).toBe("");
  expect(f.history.execute.mock.calls).toHaveLength(readsBeforeExcluded);
  const patch = (sources: unknown[], revision = 1) => f.ui.act!({ id: "drafts.patch", value: JSON.stringify({ canvasId: data.canvasId, draftId, revision, sources }) }, f.context);
  await expect(patch([{ source: `standalone:${attachmentId}`, depth: "full", excluded: false }])).rejects.toThrow("source unavailable");
  await expect(patch([{ source: `standalone:${randomUUID()}`, depth: "node", excluded: true }])).rejects.toThrow("source unavailable");
  await patch([{ source: `standalone:${attachmentId}`, depth: "full", excluded: true }]);
  const editedExcluded = await draftProvider.resolve!({ ...draftResource, resourceId: JSON.stringify({ canvasId: data.canvasId, draftId, revision: 2 }) }, f.context);
  expect(editedExcluded.text).toBe("");
  expect(f.history.execute.mock.calls).toHaveLength(readsBeforeExcluded);
  await patch([], 2);
  expect(((await f.render()).data as any).drafts.find((draft: { id: string }) => draft.id === draftId)).toMatchObject({ revision: 3, sources: [] });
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

test("node mentions and follow-up context reject mismatched attachment identities", async () => {
  const f = await setup();
  const original = f.history.execute.getMockImplementation()!;
  let returnedId = "wrong-file";
  f.history.execute.mockImplementation(async (command, context) => {
    if (command.action === "attachment") return { attachment: { id: returnedId, name: "Evidence.txt" }, text: "EXACT_ATTACHMENT_EVIDENCE", revision: "a".repeat(64), truncated: false } as unknown as HistoryConversationPage;
    const page = await original(command, context);
    return { ...page, messages: page.messages.map(message => message.id === "u1" ? { ...message, attachments: [{ id: "expected-file", name: "Evidence.txt" }] } : message) };
  });
  const view = await f.render("one");
  expect(view.conversationView!.followupContexts![0]!.reference.revision).toBe("unavailable");
  const request = { locale: "en", query: "", resourceId: JSON.stringify({ canvasId: (view.data as any).canvasId, sessionId: "one", messageId: "u1" }) };
  const provider = f.module!.composer![0]!;
  await expect(provider.execute!(request, f.context)).rejects.toThrow("identity changed");
  await expect(provider.resolve!(request, f.context)).rejects.toThrow("identity changed");
  returnedId = "expected-file";
  expect((await provider.resolve!(request, f.context)).text).toContain("EXACT_ATTACHMENT_EVIDENCE");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("automatic layout persists missing native positions without overriding manual coordinates or adding undo entries", async () => {
  const f = await setup();
  const data = (await f.render("one")).data as any;
  const act = (id: string, value: unknown) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("positions.scoped", { canvasId: data.canvasId, value: [{ id: "one:u1", x: 100, y: 200 }] });
  const before = JSON.parse(await readFile(join(f.path, "canvas.json"), "utf8")).nativeCanvases[0];
  await act("positions.ensure", { canvasId: data.canvasId, value: [{ id: "one:u1", x: 900, y: 900 }] });
  let saved = JSON.parse(await readFile(join(f.path, "canvas.json"), "utf8")).nativeCanvases[0];
  expect(saved.positions).toEqual(before.positions);
  expect(saved.undoDisplay).toEqual(before.undoDisplay);
  await expect(act("positions.ensure", { canvasId: data.canvasId, value: [{ id: "two:u2", x: 1, y: 2 }] })).rejects.toThrow("source unavailable");
  await act("positions.scoped", { canvasId: data.canvasId, value: [] });
  const undoBefore = JSON.parse(await readFile(join(f.path, "canvas.json"), "utf8")).nativeCanvases[0].undoDisplay;
  await act("positions.ensure", { canvasId: data.canvasId, value: [{ id: "one:u1", x: 350, y: 640 }] });
  saved = JSON.parse(await readFile(join(f.path, "canvas.json"), "utf8")).nativeCanvases[0];
  expect(saved.positions).toEqual([{ id: "one:u1", x: 350, y: 640 }]);
  expect(saved.undoDisplay).toEqual(undoBefore);
  const restarted = await activate(f.host);
  expect(((await restarted!.ui![0]!.render({ id: f.ui.id, projectId: "p", sessionId: "", locale: "en" }, f.context)).data as any).positions).toEqual(saved.positions);
});

test.each(["manual", "archive"] as const)("automatic layout respects concurrent %s changes during native history reads", async mode => {
  const f = await setup();
  const data = (await f.render("one")).data as any;
  const original = f.history.execute.getMockImplementation()!;
  let changed = false;
  f.history.execute.mockImplementation(async (command, context) => {
    const result = await original(command, context);
    if (!changed) {
      changed = true;
      const value = mode === "manual" ? { canvasId: data.canvasId, value: [{ id: "one:u1", x: 750, y: 840 }] } : { canvasId: data.canvasId, archived: true };
      await f.ui.act!({ id: mode === "manual" ? "positions.scoped" : "canvas.archive", value: JSON.stringify(value) }, f.context);
    }
    return result;
  });
  const write = f.ui.act!({ id: "positions.ensure", value: JSON.stringify({ canvasId: data.canvasId, value: [{ id: "one:u1", x: 80, y: 80 }] }) }, f.context);
  if (mode === "manual") await write;
  else await expect(write).rejects.toThrow("Canvas changed");
  const canvas = JSON.parse(await readFile(join(f.path, "canvas.json"), "utf8")).nativeCanvases.find((item: { id: string }) => item.id === data.canvasId);
  expect(canvas.positions).toEqual(mode === "manual" ? [{ id: "one:u1", x: 750, y: 840 }] : []);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("node resolution covers only full ancestor bodies represented in the same captured graph", async () => {
  const f = await setup();
  f.records.set("three", { projectId: "p", messages: [{ id: "u3", role: "user", text: "Earlier ancestor" }] });
  const canvasId = ((await f.render("one")).data as any).canvasId;
  await f.render("two"); await f.render("three");
  const node = f.module!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  const resolve = (sessionId: string, messageId: string) => node.resolve!({ locale: "en", query: "", resourceId: JSON.stringify({ canvasId, sessionId, messageId }) }, f.context);
  const save = (depth: "full" | "node") => f.ui.act!({ id: "references.set", value: JSON.stringify({ canvasId, references: [{ source: "three:u3", target: "one:u1", depth: "full", excluded: false }, { source: "one:u1", target: "two:u2", depth, excluded: false }] }) }, f.context);
  await save("node");
  const shallow = await resolve("two", "u2") as import("@modera/contracts").ComposerResolvedContext;
  expect(shallow.text).toContain("First question");
  expect(shallow.text).not.toContain("Earlier ancestor");
  expect(shallow.consumedReferences).toBeUndefined();
  await save("full");
  const ancestor = await resolve("one", "u1"), earlier = await resolve("three", "u3");
  const full = await resolve("two", "u2") as import("@modera/contracts").ComposerResolvedContext;
  expect(full.text).toContain("Earlier ancestor");
  expect(full.consumedReferences).toHaveLength(2);
  expect(full.consumedReferences).toEqual(expect.arrayContaining([
    { providerId: node.id, resourceId: JSON.stringify({ canvasId, sessionId: "one", messageId: "u1" }), revision: ancestor.revision },
    { providerId: node.id, resourceId: JSON.stringify({ canvasId, sessionId: "three", messageId: "u3" }), revision: earlier.revision },
  ]));
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("mention merging deduplicates graph roots and preserves explicit edge scope", async () => {
  const f = await setup();
  await f.render("one");
  const data = (await f.render("two")).data as any;
  const draftId = randomUUID();
  const act = (id: string, value: unknown) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("drafts.create", { canvasId: data.canvasId, draftId, x: 100, y: 100, sources: [{ source: "one:u1", depth: "node", excluded: true }] });
  const references = [];
  for (const [sessionId, messageId] of [["one", "u1"], ["two", "u2"]]) {
    const resourceId = JSON.stringify({ canvasId: data.canvasId, sessionId, messageId });
    const value = await f.module!.composer![0]!.resolve!({ locale: "en", query: "", resourceId }, f.context);
    references.push({ providerId: "modera.canvas.nodes", resourceId, revision: value.revision });
  }
  await act("drafts.references", { canvasId: data.canvasId, draftId, revision: 0, references: [...references, references[1]] });
  const merged = ((await f.render()).data as any).drafts[0];
  expect(merged).toMatchObject({ revision: 1, sources: [{ source: "one:u1", depth: "node", excluded: true }, { source: "two:u2", depth: "full", excluded: false }] });
  await act("drafts.references", { canvasId: data.canvasId, draftId, revision: 1, references });
  expect(((await f.render()).data as any).drafts[0]).toEqual(merged);
  await expect(act("drafts.references", { canvasId: data.canvasId, draftId, revision: 1, references: [{ ...references[0], revision: "0".repeat(64) }] })).rejects.toThrow("revision changed");
  expect(((await f.render()).data as any).drafts[0]).toEqual(merged);
  await act("drafts.references", { canvasId: data.canvasId, draftId, revision: 1, references: [] });
  expect(((await f.render()).data as any).drafts[0]).toMatchObject({ revision: 2, sources: [{ source: "one:u1", depth: "node", excluded: true }], mentions: [] });
  await act("drafts.references", { canvasId: data.canvasId, draftId, revision: 2, references: [] });
  expect(((await f.render()).data as any).drafts[0].revision).toBe(2);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("draft mention pins survive persistence and reject changed body before capture, while excluded sources stay editable", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  const draftId = randomUUID(), resourceId = JSON.stringify({ canvasId, sessionId: "one", messageId: "u1" });
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("drafts.create", { canvasId, draftId, x: 100, y: 100, sources: [] });
  const node = f.module!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  const body = await node.resolve!({ locale: "en", query: "", resourceId }, f.context);
  await act("drafts.references", { canvasId, draftId, revision: 0, references: [{ providerId: node.id, resourceId, revision: body.revision }] });
  const restored = new CanvasStore(join(f.path, "canvas.json"));
  await restored.initialize();
  const stored = await restored.read();
  expect(stored.nativeCanvases?.find(item => item.id === canvasId)?.drafts?.[0]?.mentions?.[0]).toMatchObject({ source: "one:u1", introduced: true, revision: body.revision });
  f.records.get("one")!.messages[1]!.text = "Changed source body";
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  const beforeReads = f.history.execute.mock.calls.length;
  await expect(provider.resolve!({ locale: "en", query: "", resourceId: JSON.stringify({ canvasId, draftId, revision: 1 }) }, f.context)).rejects.toThrow("Mention source revision changed");
  expect(f.history.execute.mock.calls.length - beforeReads).toBe(1);
  const afterFailure = new CanvasStore(join(f.path, "canvas.json"));
  await afterFailure.initialize();
  expect((await afterFailure.read()).nativeCanvases?.find(item => item.id === canvasId)?.contextCaptures ?? []).toEqual([]);
  await act("drafts.patch", { canvasId, draftId, revision: 1, sources: [{ source: "one:u1", depth: "node", excluded: true }] });
  const excluded = await provider.resolve!({ locale: "en", query: "", resourceId: JSON.stringify({ canvasId, draftId, revision: 2 }) }, f.context);
  expect(excluded.text).toBe("");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test.each(["switch", "newer-draft", "cancel"])("mention sync rejects %s during native source reads without overwriting newer metadata", async mode => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId, draftId = randomUUID();
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("drafts.create", { canvasId, draftId, x: 100, y: 100, sources: [] });
  const node = f.module!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  const resourceId = JSON.stringify({ canvasId, sessionId: "one", messageId: "u1" });
  const pin = await node.resolve!({ locale: "en", query: "", resourceId }, f.context);
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementationOnce(async (command, context) => {
    if (mode === "switch") await act("canvas.create", { title: "Other" });
    if (mode === "newer-draft") await act("drafts.patch", { canvasId, draftId, revision: 0, x: 200 });
    if (mode === "cancel") await act("drafts.cancel", { canvasId, draftId, revision: 0 });
    return read(command, context);
  });
  await expect(act("drafts.references", { canvasId, draftId, revision: 0, references: [{ providerId: node.id, resourceId, revision: pin.revision }] })).rejects.toThrow("Draft context changed while merging mentions");
  const restored = new CanvasStore(join(f.path, "canvas.json"));
  await restored.initialize();
  const saved = await restored.read(), canvas = saved.nativeCanvases!.find(item => item.id === canvasId)!;
  if (mode === "cancel") {
    expect(canvas.drafts).toEqual([]);
    expect(canvas.cancelledDraftIds).toContain(draftId);
  } else expect(canvas.drafts).toEqual([{ id: draftId, x: mode === "newer-draft" ? 200 : 100, y: 100, revision: mode === "newer-draft" ? 1 : 0, sources: [] }]);
  if (mode === "switch") {
    expect(saved.activeCanvases!.find(item => item.projectId === "p")!.canvasId).not.toBe(canvasId);
    expect(saved.nativeCanvases!.find(item => item.id !== canvasId)!.drafts ?? []).toEqual([]);
  }
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("material mention raw revisions block draft capture and excluded references do not reread the file", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId, draftId = randomUUID();
  const attachmentId = "33333333-3333-4333-8333-333333333333";
  let revision = "a".repeat(64);
  const read = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => command.action === "material" ? ({ id: attachmentId, name: "Pinned.txt", attachment: { id: attachmentId, name: "Pinned.txt" }, text: "Stable parsed material body", revision, truncated: false } as never) : read(command, context));
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("materials.auto", { canvasId, enabled: false });
  await act("materials.add", { canvasId, attachmentIds: [attachmentId], x: 0, y: 0 });
  await act("drafts.create", { canvasId, draftId, x: 100, y: 100, sources: [] });
  const material = f.module!.composer!.find(item => item.id === "modera.canvas.materials")!;
  const resourceId = JSON.stringify({ canvasId, attachmentId });
  const pin = await material.resolve!({ locale: "en", query: "", resourceId }, f.context);
  await act("drafts.references", { canvasId, draftId, revision: 0, references: [{ providerId: material.id, resourceId, revision: pin.revision }] });
  revision = "b".repeat(64);
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  await expect(provider.resolve!({ locale: "en", query: "", resourceId: JSON.stringify({ canvasId, draftId, revision: 1 }) }, f.context)).rejects.toThrow("Mention source revision changed");
  const afterFailure = new CanvasStore(join(f.path, "canvas.json"));
  await afterFailure.initialize();
  expect((await afterFailure.read()).nativeCanvases?.find(item => item.id === canvasId)?.contextCaptures ?? []).toEqual([]);
  await act("drafts.patch", { canvasId, draftId, revision: 1, sources: [{ source: `standalone:${attachmentId}`, depth: "full", excluded: true }] });
  const reads = f.history.execute.mock.calls.filter(([command]) => command.action === "material").length;
  const excluded = await provider.resolve!({ locale: "en", query: "", resourceId: JSON.stringify({ canvasId, draftId, revision: 2 }) }, f.context);
  expect(excluded.text).toBe("");
  expect(f.history.execute.mock.calls.filter(([command]) => command.action === "material")).toHaveLength(reads);
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test("removing an unavailable mention does not reread its deleted native source or execute", async () => {
  const f = await setup(), canvasId = ((await f.render("one")).data as any).canvasId;
  const draftId = randomUUID(), resourceId = JSON.stringify({ canvasId, sessionId: "one", messageId: "u1" });
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  await act("drafts.create", { canvasId, draftId, x: 100, y: 100, sources: [] });
  const node = f.module!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  const body = await node.resolve!({ locale: "en", query: "", resourceId }, f.context);
  await act("drafts.references", { canvasId, draftId, revision: 0, references: [{ providerId: node.id, resourceId, revision: body.revision }] });
  f.records.delete("one");
  const beforeReads = f.history.execute.mock.calls.length;
  await act("drafts.references", { canvasId, draftId, revision: 1, references: [] });
  expect(f.history.execute.mock.calls.length).toBe(beforeReads);
  const restored = new CanvasStore(join(f.path, "canvas.json"));
  await restored.initialize();
  expect((await restored.read()).nativeCanvases?.find(item => item.id === canvasId)?.drafts?.[0]).toMatchObject({ revision: 2, sources: [], mentions: [] });
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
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
  const identity = JSON.parse(request.resourceId);
  const equivalentNode = await provider.execute!({ ...request, resourceId: JSON.stringify({ messageId: identity.messageId, sessionId: identity.sessionId, canvasId: identity.canvasId }, null, 2) }, fixture.context);
  expect(equivalentNode).toEqual(edits);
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

test.each(["switch", "archive", "newer-reference"] as const)("reference save rejects %s during native evidence reads", async reason => {
  const f = await setup(); await f.render("one");
  const data = (await f.render("two")).data as any;
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context);
  const edge = { source: "one:u1", target: "two:u2", depth: "node", excluded: false };
  const original = f.history.execute.getMockImplementation()!;
  let changed = false;
  f.history.execute.mockImplementation(async (command, context) => {
    if (!changed) {
      changed = true;
      if (reason === "switch") await act("canvas.create", { title: "Other" });
      if (reason === "archive") await act("canvas.archive", { canvasId: data.canvasId, archived: true });
      if (reason === "newer-reference") await act("references.set", { canvasId: data.canvasId, references: [{ ...edge, depth: "full" }] });
    }
    return original(command, context);
  });
  await expect(act("references.set", { canvasId: data.canvasId, references: [edge] })).rejects.toThrow("Canvas changed");
  const saved = new CanvasStore(join(f.path, "canvas.json")); await saved.initialize();
  const canvas = (await saved.read()).nativeCanvases!.find(item => item.id === data.canvasId)!;
  expect(canvas.references ?? []).toEqual(reason === "newer-reference" ? [{ ...edge, depth: "full" }] : []);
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

test.each(["starting", "running", "pause-requested", "paused"] as const)("running context remains blocked without warning on independent branches during %s", async status => {
  const f = await setup(); await f.render("one");
  const data = (await f.render("two")).data as any;
  const original = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => ({ ...await original(command, context), ...(command.sessionId === "one" ? { run: { status, startMessageId: "u1" } } : {}) }));
  const view = await f.render();
  expect((view.data as any).warnings).toEqual([]);
  expect(view.conversationView!.followupContexts!.find(item => item.sessionId === "one")!.reference.revision).toBe("unavailable");
  expect(view.conversationView!.followupContexts!.find(item => item.sessionId === "two")!.reference.revision).not.toBe("unavailable");
  const provider = f.module!.composer!.find(item => item.id === "modera.canvas.nodes")!;
  await expect(provider.resolve!({ resourceId: JSON.stringify({ canvasId: data.canvasId, sessionId: "one", messageId: "u1" }) } as never, f.context)).rejects.toThrow("Wait for native execution");
  const draftId = randomUUID();
  await f.ui.act!({ id: "drafts.create", value: JSON.stringify({ canvasId: data.canvasId, draftId, x: 0, y: 0, sources: [{ source: "one:u1", depth: "node", excluded: false }] }) }, f.context);
  const draftProvider = f.module!.composer!.find(item => item.id === "modera.canvas.drafts")!;
  await expect(draftProvider.resolve!({ resourceId: JSON.stringify({ canvasId: data.canvasId, draftId, revision: 0 }) } as never, f.context)).rejects.toThrow("Wait for native execution");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
});

test.each(["starting", "running", "pause-requested", "paused"] as const)("independent reference editing and restore remain available during %s execution", async status => {
  const f = await setup(); await f.render("one"); await f.render("two");
  f.records.set("three", { projectId: "p", messages: [{ id: "u3", role: "user", text: "Independent question" }] });
  const data = (await f.render("three")).data as any;
  const request = { id: f.ui.id, projectId: "p", sessionId: "three", locale: "en" };
  const act = (id: string, value: object) => f.ui.act!({ id, value: JSON.stringify(value) }, f.context, request);
  const original = f.history.execute.getMockImplementation()!;
  f.history.execute.mockImplementation(async (command, context) => ({ ...await original(command, context), ...(command.sessionId === "one" ? { run: { status, startMessageId: "u1" } } : {}) }));
  const edge = { source: "two:u2", target: "three:u3", depth: "node", excluded: false };
  await act("references.set", { canvasId: data.canvasId, references: [edge] });
  const references = async () => JSON.parse(await readFile(join(f.path, "canvas.json"), "utf8")).nativeCanvases.find((canvas: { id: string }) => canvas.id === data.canvasId).references;
  expect(await references()).toEqual([edge]);
  await act("display.undo", { canvasId: data.canvasId });
  expect(await references()).toEqual([]);
  await act("display.redo", { canvasId: data.canvasId });
  expect(await references()).toEqual([edge]);
  await expect(act("references.set", { canvasId: data.canvasId, references: [edge, { ...edge, source: "one:u1" }] })).rejects.toThrow("Wait for native execution");
  expect(f.scheduling.startRole).not.toHaveBeenCalled();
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
