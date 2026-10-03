import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import type { PluginContext, ToolContext } from "@modera/plugin-sdk";
import { activate } from "../src/index";
import { CanvasStore } from "../src/store";

async function setup() {
  const path = await mkdtemp(join(tmpdir(), "modera-project-canvas-"));
  const controller = new AbortController();
  onTestFinished(async () => { controller.abort(); await rm(path, { recursive: true, force: true }); });
  const records = new Map<string, { projectId: string; messages: { id: string; role: "user" | "assistant"; text: string }[] }>([
    ["one", { projectId: "p", messages: [{ id: "u1", role: "user", text: "First question" }, { id: "a1", role: "assistant", text: "Original answer" }] }],
    ["two", { projectId: "p", messages: [{ id: "u2", role: "user", text: "Branch question" }] }],
  ]);
  const history = { execute: vi.fn(async (command, context) => {
    const record = records.get(command.sessionId);
    if (!record || record.projectId !== context.projectId) throw new Error("History source unavailable");
    return { sessionId: command.sessionId, title: command.sessionId, revision: "v1", messages: record.messages.map(message => ({ ...message, createdAt: "now", offset: 0, nextOffset: null })), nextCursor: null, historical: true };
  }) };
  const scheduling = { startRole: vi.fn() };
  const host = { storagePath: path, history, scheduling, signal: controller.signal, invalidateUi: vi.fn() } as unknown as PluginContext;
  const module = await activate(host), ui = module!.ui![0]!;
  const context = { projectId: "p", sessionId: "", runId: "ui", signal: controller.signal } as ToolContext;
  const render = (sessionId = "", projectId = "p") => ui.render({ id: ui.id, projectId, sessionId, locale: "en" }, { ...context, projectId, sessionId });
  return { path, host, module, ui, render, context, records, history, scheduling };
}
test("has one project workbench and no conversation-topbar entry or separate executor", async () => {
  const fixture = await setup();
  expect(fixture.module!.ui).toHaveLength(1);
  expect(fixture.ui.id).toBe("modera.canvas.workbench");
  expect(fixture.ui.conversationView?.placement).toBe("workbench");
  await fixture.render(); await fixture.render("one");
  expect(fixture.scheduling.startRole).not.toHaveBeenCalled();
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
  expect(JSON.parse(disk).projectMaps[0].sessionIds).toEqual(["one", "two"]);
});
test("persists qualified positions without replacing other session identities", async () => {
  const fixture = await setup();
  await fixture.render("one"); await fixture.render("two");
  await fixture.ui.act!({ id: "positions", value: JSON.stringify([{ id: "one:u1", x: 12, y: 25 }, { id: "two:u2", x: 320, y: 310 }]) }, fixture.context, { id: fixture.ui.id, sessionId: "", projectId: "p", locale: "en" });
  const data = (await fixture.render()).data as any;
  expect(data.positions).toHaveLength(2);
  expect(data.transcripts).toHaveLength(2);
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
  expect((await fixture.render() as any).conversationView).toEqual({ hasContent: false });
  expect((await fixture.render("one") as any).conversationView).toEqual({ hasContent: true });
  fixture.records.delete("one");
  expect((await fixture.render() as any).conversationView).toEqual({ hasContent: false });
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
