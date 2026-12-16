import { resolve, join } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import type { PluginUiRequest, ToolContext } from "@yomni/contracts";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { ConversationRecordCreate } from "@yomni/contracts/conversation-records";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { ModelCliOwner } from "../src/owner";
import { historyWorkspaces } from "../src/session-history-workspaces";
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

test("retains the active history page when the initial delayed filters repeat the current query", async () => {
  const row = { ...current, messages: Array.from({ length: 20 }, (_, i) => ({
    role: "user" as const, text: "history " + (i + 1),
  })) };
  const history = new SessionHistory(async () => ({ records: [row], partial: false }));
  const view = sessionHistoryPanel(history, {
    workspaces: async () => [{ path: workspacePath, projectId: "project", projectName: "Project" }],
    prepareTerminal: async () => { throw new Error("Reading history should never launch a terminal"); },
    reveal: async () => {}, openWorkspace: async () => {},
  });
  const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "zh-CN", mountId: "new-panel" };
  const render = async () => (await view.render(request, context)).data as HistoryPanelView;
  const act = (id: string, value: string) => view.act!({ id, value }, context, request);
  try {
    await render();
    await act("details", row.entry.key);
    const latest = (await render()).details!.window!;
    await act("message-page", JSON.stringify({ key: row.entry.key, version: latest.version, before: latest.start }));
    const previous = (await render()).details!.window!;
    expect(previous).toMatchObject({ start: 4, end: 12, total: 20 });
    const filters = { scope: "workspace", text: "", hideEmpty: false, sort: "updated" };
    await act("query", JSON.stringify(filters));
    expect((await render()).details?.window).toEqual(previous);
    await act("query", JSON.stringify({ ...filters, agents: [] }));
    expect((await render()).details).toBeUndefined();
  } finally { history.close(); }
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
    prepareTerminal: async () => { throw new Error("Unexpected terminal"); },
    reveal: async () => {}, openWorkspace: async () => {},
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
    prepareTerminal: async () => { throw new Error("Unexpected terminal"); },
    reveal: async () => {}, openWorkspace: async () => {},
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

test("uses the mount's command only once when paging and rejects a stale worktree catalog", async () => {
  const project = { id: "project", source: "local" as const, name: "Project", path: workspacePath, resourceId: "root" };
  const workspaces = historyWorkspaces(async () => ({ items: [project], activeId: project.id }));
  const history = new SessionHistory(async () => ({ records: [other], partial: false }));
  const view = sessionHistoryPanel(history, {
    workspaces, prepareTerminal: async () => { throw new Error("Unexpected terminal"); },
    reveal: async () => {}, openWorkspace: async () => {},
  });
  const request: PluginUiRequest = { id: view.id, sessionId: "session", mountId: "test-1", locale: "en" };
  const execute = vi.fn(async () => ({ entries: [
    { path: workspacePath, resourceId: "root" }, { path: sibling, branch: "feature", resourceId: "registered" },
  ] }));
  const execution = { request, context, command: { execute } };
  const action = { id: "query", value: '{"scope":"project"}' };
  const data = async () => (await view.render({ ...request, action }, context, execution)).data as HistoryPanelView;
  try {
    await view.act!(action, context, request);
    expect((await data()).entries[0]?.worktree).toBe("feature");
    expect(execute).toHaveBeenCalledWith("yomni.worktrees.list", {});
    expect((await data()).entries[0]?.worktree).toBe("feature");
    expect(execute).toHaveBeenCalledTimes(1);
    project.resourceId = "replaced";
    expect((await data()).entries).toHaveLength(0);
    await view.unmount!(request, context);
    expect(((await view.render(request, context)).data as HistoryPanelView).entries).toHaveLength(0);
  } finally {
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
    workspaces: historyWorkspaces(async () => ({ activeId: "project", items: [
      { id: "project", source: "local", path: workspacePath, resourceId: "root", name: "Project" },
    ] })),
    chatSources: async () => [{ agent: "claude", root }],
    canBindWorkspace: true,
    prepareTerminal: async (result, _context, fork) => {
      expect(fork).toBe(true);
      expect(result.launch?.args).toEqual(["--resume", "session-from-cli", "--fork-session"]);
      expect(result.launch?.cwd).toBe(sibling);
      expect(result.launchWorkspace).toEqual(worktree);
      expect(result.launchChatWorkspace).toBeUndefined();
      return { conversationId: "terminal-tab", projectId: "project" };
    },
    queuePresentation: (...args) => { pending.push(args); },
    openChat: async (input, resume) => {
      expect([input.id, resume]).toEqual([record.id, true]);
      return "native-chat";
    },
    reveal: async () => {}, openWorkspace: async () => {},
  });
  try {
    const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "en" };
    const execution = { request, context, command: { execute: async () => ({ entries: [{ ...worktree, branch: worktree.worktree }] }) } };
    const data = async () => (await view.render(request, context, execution)).data as HistoryPanelView;
    const act = async (action: string) => view.act!({ id: "session-action", value: JSON.stringify({ key: record.entry.key, action }) }, context, request);
    await view.act!({ id: "query", value: '{"scope":"project"}' }, context, request);
    expect((await data()).entries[0]?.actions).toEqual(expect.arrayContaining(["resume-chat", "resume", "fork-terminal"]));
    await act("resume-chat");
    expect((await data()).effect).toMatchObject({ conversationId: "native-chat" });
    await act("fork-terminal");
    expect((await data()).effect).toMatchObject({ conversationId: "terminal-tab" });
    expect(pending).toEqual([[{ mode: "chat" }, "native-chat", "project"]]);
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
    prepareTerminal: async (result, _context, fork) => {
      expect(fork).toBe(false);
      expect(result.launchChatWorkspace).toEqual(worktree);
      expect(result.launchWorkspace).toEqual(worktree);
      expect([result.launch?.args, result.launch?.cwd]).toEqual([["resume", "original"], cwd]);
      return { conversationId: "native-chat", projectId: "project" };
    },
    jumpWorkspace: async (target) => {
      expect(target).toEqual(worktree);
      return "worktree-tab";
    },
    queuePresentation: (...args) => { pending.push(args); },
    openChat: async (record, resume, scope) => {
      expect([record.id, resume, scope.projectId]).toEqual(["original", true, "project"]);
      return "native-chat";
    },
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
    expect(pending).toEqual([[{ mode: "chat" }, "bound-chat", "project"]]);
    existingChat = undefined;
    await act("continue");
    expect((await data()).effect).toMatchObject({ conversationId: "native-chat" });
    expect(pending).toEqual([[{ mode: "chat" }, "bound-chat", "project"], [{ mode: "chat" }, "native-chat", "project"]]);
    await act("resume");
    expect((await data()).effect).toMatchObject({ conversationId: "native-chat" });
  } finally {
    history.close();
  }
});

test("opens terminal-only history in the main terminal only when explicitly requested", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-history-resume-"));
  const path = join(directory, "transcript.jsonl");
  await writeFile(path, "{}\n");
  const record = sessionRecord("codex", directory, path, "original", new Date(), {
    cwd: workspacePath, messages: [{ role: "user", text: "Continue in my original directory." }],
  });
  const history = new SessionHistory(async () => ({ records: [record], partial: false }));
  const prepareTerminal = vi.fn<Parameters<typeof sessionHistoryPanel>[1]["prepareTerminal"]>(async ({ launch, currentWorktree, launchChatWorkspace }, scope, fork) => {
    expect([launch?.args, launch?.cwd, scope.projectId]).toEqual([["resume", "original"], workspacePath, "project"]);
    expect([currentWorktree, launchChatWorkspace, fork]).toEqual([true, undefined, false]);
    return { conversationId: "main-workspace", projectId: "project" };
  });
  const view = sessionHistoryPanel(history, {
    workspaces: async () => [],
    prepareTerminal,
    reveal: async () => {}, openWorkspace: async () => {},
  });
  try {
    const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "en" };
    await view.render(request, context);
    const action = (action: string) => ({ id: "session-action", value: JSON.stringify({ key: record.entry.key, action }) });
    await expect(view.act!(action("continue"), context, request)).rejects.toThrow("resuming in chat");
    expect(prepareTerminal).not.toHaveBeenCalled();
    await view.act!(action("resume"), context, request);
    const rendered = await view.render({ ...request, action: action("resume") }, context);
    expect(rendered.data).toMatchObject({ effect: { conversationId: "main-workspace" } });
  } finally {
    history.close();
  }
});

test("continues local Codex history as a bound chat without a saved connection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-codex-history-connection-"));
  const path = join(directory, "transcript.jsonl");
  await writeFile(path, "{}\n");
  const record = sessionRecord("codex", directory, path, "original-codex", new Date(), {
    cwd: workspacePath, model: "fixture", messages: [{ role: "user", text: "Open in Chat." }], lastTurnId: "turn-1",
  });
  const history = new SessionHistory(async () => ({ records: [record], partial: false }));
  const saved = new Map();
  const create = vi.fn(async (_method: string, input: ConversationRecordCreate) => {
    const result = { id: input.id, projectId: input.projectId, ...input.initial };
    saved.set(result.id, result);
    return result;
  });
  const publish = vi.fn(async () => {});
  vi.stubEnv("CODEX_HOME", directory);
  const discover = vi.spyOn(ConnectionService.prototype, "findAgentExecutable").mockReturnValue(process.execPath);
  const owner = new ModelCliOwner({ storagePath: directory, pluginId: "yomni.model-cli", signal, services: {
    registry: { call: publish }, recordsWrite: { call: create }, recordsQuery: {
      call: async (method: string, input: { id?: string }) => method === "list" ? [...saved.values()] : saved.get(input.id),
    },
  } } as unknown as PluginContext);
  const terminal = vi.fn(async () => { throw new Error("Unexpected terminal"); });
  const pending: unknown[][] = [];
  const store = new ConnectionStore(directory);
  const view = sessionHistoryPanel(history, {
    workspaces: async () => [{ path: workspacePath, projectId: "project", projectName: "Project" }],
    chatSources: () => owner.historyChatSources(signal),
    findChat: (record, projectId, signal) => owner.resumeBoundHistoryChat(record, projectId, signal),
    openChat: (record, resume, context) => owner.openHistoryChat(record, resume, context),
    queuePresentation: (...args) => { pending.push(args); }, prepareTerminal: terminal,
    reveal: async () => {}, openWorkspace: async () => {},
  });
  try {
    const request: PluginUiRequest = { id: view.id, sessionId: "session", locale: "en" };
    expect((await view.render(request, context)).data).toMatchObject({ entries: [{ actions: expect.arrayContaining(["continue", "resume-chat"]) }] });
    expect(await store.list()).toHaveLength(0);
    const action = { id: "session-action", value: JSON.stringify({ key: record.entry.key, action: "continue" }) };
    await view.act!(action, context, request);
    const [profile] = await store.list();
    const id = [...saved.keys()][0];
    expect(profile).toMatchObject({ adapterId: "codex", authentication: "cli", models: ["fixture"], enabled: true });
    const bound=await store.loadConversationBinding(profile!.id, id, "project");
    expect(bound).toMatchObject({threadId:record.id,lastTurnId:"turn-1",nativeRoot:directory});
    await store.saveConversationBinding(profile!.id,id,"project",{...bound!,nativeRoot:join(directory,"other")});
    expect(await owner.resumeBoundHistoryChat(record,"project",signal)).toBeUndefined();
    await expect(owner.openHistoryChat(record,true,{...context,workspaces:[{path:workspacePath,projectId:"project",projectName:"Project"}]}))
      .rejects.toThrow(/original CLI configuration/);
    await store.saveConversationBinding(profile!.id,id,"project",bound!);
    expect(saved.get(id)?.preferences.modelSelection).toMatchObject({ profileId: profile!.id, model: "fixture" });
    expect(pending[0]).toEqual([{ mode: "chat" }, id, "project"]);
    expect(publish).toHaveBeenCalledWith("publish", expect.objectContaining({
      id: "connections", profiles: [expect.objectContaining({ id: profile!.id })],
    }));
    publish.mockClear();
    await view.act!(action, context, request);
    expect(create).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
    expect(terminal).not.toHaveBeenCalled();

    await store.save({ ...profile!, enabled: false });
    const another = sessionRecord("codex", directory, path, "another-codex", new Date(), {
      cwd: workspacePath, model: "fixture", messages: [{ role: "user", text: "Another old chat." }],
    });
    await expect(owner.openHistoryChat(another, true, { ...context, workspaces: [{ path: workspacePath, projectId: "project", projectName: "Project" }] }))
      .rejects.toThrow("connect this agent");
    expect(await store.list()).toEqual([expect.objectContaining({ id: profile!.id, enabled: false })]);
  } finally {
    owner.close();
    history.close();
    discover.mockRestore();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  ["same model after switch", "next", ["next[1m]"], "next[1m]"],
  ["bare fallback", "next[1m]", ["next"], "next"],
  ["exact takes priority", "next", ["next[1m]", "next"], "next"],
  ["unknown variant", "next[2m]", ["next[1m]"], "default"],
  ["unknown model", "other", ["next[1m]"], "default"],
] as const)("binds a Claude history chat to the original profile and thread for %s", async (_, model, models, expected) => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-claude-restore-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", directory);
  const store = new ConnectionStore(directory);
  const create = vi.fn(async (_method: string, input: ConversationRecordCreate) => ({ id: input.id }));
  const owner = new ModelCliOwner({ storagePath: directory, pluginId: "yomni.model-cli", signal, services: {
    recordsWrite: { call: create }, recordsQuery: { call: async (method: string) => method === "list" ? [] : undefined },
  } } as unknown as PluginContext);
  try {
    const profile = await store.save({ name: "test", adapterId: "claude", executable: "claude",
      authentication: "cli", enabled: true, models: ["default", ...models] });
    const path = join(directory, "session.jsonl");
    await writeFile(path, "{}\n");
    const record = sessionRecord("claude", directory, path, "original", new Date(), {
      cwd: workspacePath, model, messages: [{ role: "user", text: "Continue" }],
    });
    const id = await owner.openHistoryChat(record, true, { ...context,
      workspaces: [{ path: workspacePath, projectId: "project", projectName: "Project" }] });
    expect(create.mock.calls[0]?.[1].initial?.preferences?.modelSelection).toMatchObject({ profileId: profile.id, model: expected });
    expect(await store.loadConversationBinding(profile.id, id, "project")).toMatchObject({
      nativeRoot: directory, threadId: "original", requireSameThread: true,
    });
  } finally {
    owner.close();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
