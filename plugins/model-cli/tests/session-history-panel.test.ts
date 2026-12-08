import { resolve, join } from "node:path";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import type { PluginUiRequest, ToolContext } from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import { sessionHistoryPanel, type HistoryPanelView } from "../src/session-history-panel";
import { sessionRecord } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

const workspacePath = resolve("project", "source");
const sibling = resolve("worktrees", "sibling");
const root = resolve("history");
const signal = new AbortController().signal;
const context = { workspacePath, projectId: "project", sessionId: "session", signal } as ToolContext;
const prompt = "A detailed first prompt " + "with more context ".repeat(30);
const current = sessionRecord("codex", root, resolve(root, "current.jsonl"), "current", new Date("2026-12-08T00:00:00Z"), {
  cwd: workspacePath, title: "Current", messages: [{ role: "user", text: prompt }, { role: "assistant", text: "found the hidden needle in the later message" }],
});
const other = sessionRecord("claude", root, resolve(root, "other.jsonl"), "other", new Date("2026-12-07T00:00:00Z"), {
  cwd: sibling, title: "Sibling", messages: [],
});
const child = sessionRecord("codex", root, resolve(root, "child.jsonl"), "child", new Date("2026-12-07T00:00:00Z"), {
  cwd: workspacePath, title: "Child", parentId: current.id, messages: [],
});

test("switches scope, finds later message text, and reads details without a rescan", async () => {
  let scans = 0;
  const history = new SessionHistory(async () => {
    scans++;
    return { records: [current, other, child], partial: false };
  });
  const view = sessionHistoryPanel(history, {
    workspaces: async () => [{ path: workspacePath, projectId: "project", projectName: "Project" },
      { path: sibling, projectId: "project", projectName: "Project", worktree: "feature" }],
    ticket: () => "ticket", reveal: async () => {}, openWorkspace: async () => {},
  });
  const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "en" };
  const data = async () => (await view.render(request, context)).data as HistoryPanelView;
  const query = (value: unknown) => view.act!({ id: "query", value: JSON.stringify(value) }, context, request);

  expect((await data()).entries.map((item) => item.title)).toEqual(["Current"]);
  await query({ scope: "project" });
  expect((await data()).entries.map((item) => [item.title, item.worktree])).toEqual([["Current", undefined], ["Sibling", "feature"]]);
  await query({ scope: "all", text: "hidden needle", sort: "relevance", hideEmpty: true });
  expect((await data()).entries).toEqual([expect.objectContaining({ title: "Current", match: expect.stringContaining("hidden needle") })]);
  await view.act!({ id: "details", value: current.entry.key }, context, request);
  expect((await data()).details).toMatchObject({ firstPrompt: prompt, subagents: [expect.objectContaining({ title: "Child" })] });
  expect(scans).toBe(1);
  await view.act!({ id: "refresh" }, context, request);
  expect((await data()).total).toBe(1);
  expect(scans).toBe(2);
});

test("shows and searches available records while the first scan is still pending", async () => {
  const finish = Promise.withResolvers<void>();
  const started = Promise.withResolvers<(records: readonly typeof current[]) => void>();
  let scans = 0;
  let updates = 0;
  const invalidate = () => { updates++; };
  const history = new SessionHistory(async (_signal, _home, _env, _agents, _cache, publish) => {
    scans++;
    started.resolve(publish!);
    await finish.promise;
    return { records: [current, child, other], partial: false };
  }, invalidate);
  const view = sessionHistoryPanel(history, {
    background: { signal, invalidate },
    workspaces: async () => [{ path: workspacePath, projectId: "project", projectName: "Project" }],
    ticket: () => "ticket", reveal: async () => {}, openWorkspace: async () => {},
  });
  try {
    const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "en" };
    const data = async () => (await view.render(request, context)).data as HistoryPanelView;
    expect(await data()).toMatchObject({ loading: true, total: 0 });
    const scan = history.refresh(context);
    (await started.promise)([current]);
    expect(updates).toBe(1);
    expect(await data()).toMatchObject({ loading: true, total: 1, entries: [expect.objectContaining({ title: "Current" })] });
    await view.act!({ id: "query", value: '{"scope":"all","text":"hidden needle"}' }, context, request);
    expect(await data()).toMatchObject({ loading: true, total: 1 });
    await view.act!({ id: "details", value: current.entry.key }, context, request);
    expect((await data()).details?.firstPrompt).toBe(prompt);
    finish.resolve();
    await scan;
    expect(await data()).toMatchObject({ total: 1, refreshedAt: expect.any(String) });
    expect((await data()).loading).toBeUndefined();
    expect((await data()).details?.subagents).toHaveLength(1);
    expect(scans).toBe(1);
    expect(updates).toBe(2);
  } finally {
    finish.resolve();
    history.close();
  }
});

test("uses the original registered worktree for chat resume and scopes a terminal fork to its new chat", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-history-route-"));
  const path = join(root, "transcript.jsonl");
  await writeFile(path, "{}\n");
  const record = sessionRecord("claude", root, path, "session-from-cli", new Date(), {
    cwd: sibling, messages: [{ role: "user", text: "Keep the original worktree." }],
  });
  const history = new SessionHistory(async () => ({ records: [record], partial: false }));
  const pending: unknown[][] = [];
  const worktree = { path: sibling, projectId: "project", projectName: "Project", worktree: "feature", resourceId: "registered" };
  const view = sessionHistoryPanel(history, {
    workspaces: async () => [worktree],
    chatSources: async () => [{ agent: "claude", root }],
    canBindWorkspace: true,
    ticket: (launch, projectId, sessionId) => {
      expect(launch.args).toEqual(["--resume", "session-from-cli", "--fork-session"]);
      expect([projectId, sessionId, launch.cwd]).toEqual(["project", "terminal-chat", sibling]);
      return "fork-ticket";
    },
    prepareTerminalWorkspace: async (target) => {
      expect(target).toEqual(worktree);
      return "terminal-chat";
    },
    queueTerminal: (...args) => { pending.push(args); },
    openChat: async (input, resume) => {
      expect([input.id, resume]).toEqual([record.id, true]);
      return "native-chat";
    },
    reveal: async () => {}, openWorkspace: async () => {},
  });
  try {
    const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "en" };
    const data = async () => (await view.render(request, context)).data as HistoryPanelView;
    const act = async (action: string) => view.act!({ id: "session-action", value: JSON.stringify({ key: record.entry.key, action }) }, context, request);
    await view.act!({ id: "query", value: '{"scope":"project"}' }, context, request);
    expect((await data()).entries[0]?.actions).toEqual(expect.arrayContaining(["resume-chat", "resume", "fork-terminal"]));
    await act("resume-chat");
    expect((await data()).effect).toMatchObject({ conversationId: "native-chat" });
    await act("fork-terminal");
    expect((await data()).effect).toMatchObject({ conversationId: "terminal-chat" });
    expect(pending).toEqual([["fork-ticket", "terminal-chat", "project"]]);
    expect((await history.query({ scope: "all" }, { ...context, projectId: "other", workspaces: [worktree], canBindWorkspace: true }))
      .entries[0]?.actions).not.toContain("resume");
  } finally {
    history.close();
  }
});

test("continues the original chat or terminal and can jump to a worktree without launching either", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-history-continuation-"));
  const path = join(root, "transcript.jsonl");
  await writeFile(path, "{}\n");
  const nestedWorktree = join(workspacePath, ".worktrees", "feature");
  const cwd = nestedWorktree;
  const record = sessionRecord("codex", root, path, "original", new Date(), {
    cwd, messages: [{ role: "user", text: "Continue this session." }],
  });
  const history = new SessionHistory(async () => ({ records: [record], partial: false }));
  const worktree = { path: nestedWorktree, projectId: "project", projectName: "Project", worktree: "feature", resourceId: "feature" };
  const pending: unknown[][] = [];
  let existingChat: string | undefined = "bound-chat";
  const view = sessionHistoryPanel(history, {
    workspaces: async () => [{ path: workspacePath, projectId: "project", projectName: "Project" }, worktree],
    chatSources: async () => [{ agent: "codex", root }],
    canBindWorkspace: true,
    findChat: async (input, projectId) => {
      expect([input.id, projectId]).toEqual(["original", "project"]);
      return existingChat;
    },
    prepareTerminalWorkspace: async (target) => {
      expect(target).toEqual(worktree);
      return "terminal-tab";
    },
    jumpWorkspace: async (target) => {
      expect(target).toEqual(worktree);
      return "worktree-tab";
    },
    ticket: (launch, projectId, sessionId) => {
      expect([launch.args, launch.cwd, projectId, sessionId]).toEqual([["resume", "original"], cwd, "project", "terminal-tab"]);
      return "resume-ticket";
    },
    queueTerminal: (...args) => { pending.push(args); },
    openChat: async () => { throw new Error("The primary action must not adopt a terminal session."); },
    reveal: async () => {}, openWorkspace: async () => {},
  });
  try {
    const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "en" };
    const data = async () => (await view.render(request, context)).data as HistoryPanelView;
    const act = async (action: string) => view.act!({ id: "session-action", value: JSON.stringify({ key: record.entry.key, action }) }, context, request);
    await view.act!({ id: "query", value: '{"scope":"project"}' }, context, request);
    expect((await data()).entries[0]).toMatchObject({
      currentWorktree: false, actions: expect.arrayContaining(["continue", "jump-workspace", "resume-chat"]),
    });
    await act("continue");
    expect((await data()).effect).toMatchObject({ conversationId: "bound-chat" });
    await act("jump-workspace");
    expect((await data()).effect).toMatchObject({ conversationId: "worktree-tab" });
    expect(pending).toEqual([]);
    existingChat = undefined;
    await act("continue");
    expect((await data()).effect).toMatchObject({ conversationId: "terminal-tab" });
    expect(pending).toEqual([["resume-ticket", "terminal-tab", "project"]]);
  } finally {
    history.close();
  }
});

test("dispatches same-workspace terminal resume through the action renderer and keeps the original session ID", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-history-resume-"));
  const path = join(directory, "transcript.jsonl");
  await writeFile(path, "{}\n");
  const record = sessionRecord("codex", directory, path, "original", new Date(), {
    cwd: workspacePath, messages: [{ role: "user", text: "Continue in my original directory." }],
  });
  const history = new SessionHistory(async () => ({ records: [record], partial: false }));
  const view = sessionHistoryPanel(history, {
    workspaces: async () => [],
    ticket: (launch, projectId, sessionId) => {
      expect([launch.args, launch.cwd, projectId, sessionId]).toEqual([["resume", "original"], workspacePath, "project", undefined]);
      return "resume-ticket";
    },
    reveal: async () => {}, openWorkspace: async () => {},
  });
  try {
    expect(view.commands).toBeUndefined();
    expect(manifest.declarations.consumes.commands.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["yomni.terminal.open", "yomni.toast.show"]),
    );
    const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "en" };
    await view.render(request, context);
    const action = { id: "session-action", value: JSON.stringify({ key: record.entry.key, action: "continue" }) };
    const calls: unknown[][] = [];
    const execution = { context, request, command: { execute: async (...args: unknown[]) => { calls.push(args); } } };
    await view.act!(action, context, request);
    await view.render({ ...request, action }, context, execution);
    await view.render(request, context, execution);
    expect(calls).toEqual([["yomni.terminal.open", { agentLaunchTicket: "resume-ticket" }]]);
    const queued = { id: "launch-terminal", value: "0888f318-8c9f-4751-8f06-dd82eeac32be" };
    await view.act!(queued, context, request);
    await view.render({ ...request, action: queued }, context, execution);
    expect(calls[1]).toEqual(["yomni.terminal.open", { agentLaunchTicket: queued.value }]);
  } finally {
    history.close();
  }
});
