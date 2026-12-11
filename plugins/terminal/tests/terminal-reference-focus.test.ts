import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { Terminal } from "@xterm/xterm";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { afterEach, expect, it, vi } from "vitest";
import { terminalReference, terminalReferenceFocusCommand } from "../shared/terminal-reference";
import { TerminalControl } from "../src/control";
import { createTerminalLinkActions } from "../ui/terminal-link-actions";
import { processHost } from "./helpers/process-host.mjs";

const terminalPanel = "yomni.terminal.panel";
const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
});

function fixture() {
  const lifetime = new AbortController();
  disposals.push(() => lifetime.abort());
  const panels = {
    open: vi.fn(async (_id: string, _resource: string, _context: ToolContext) => {}),
    close: vi.fn(async () => {}),
    reveal: vi.fn(async (
      _id: string,
      _resource: string,
      _context: ToolContext,
      target: { sessionId: string; assertAvailable(): void },
    ) => target.assertAvailable()),
  };
  const processes = processHost(() => lifetime.signal, () => ({
    kill() {},
    onData() {},
    onExit() {},
  }));
  const sessionConnections = new Map<string, object>();
  const disconnected = new Set<object>();
  const control = new TerminalControl({
    ...processes,
    pluginId: "yomni.terminal",
    signal: lifetime.signal,
    panels,
    processPort(owner: ToolContext, processId: string) {
      const port = processes.processPort!(owner, processId);
      const connection = sessionConnections.get(owner.sessionId);
      return {
        ...port,
        remoteConnection: () => connection && !disconnected.has(connection) ? connection : undefined,
      };
    },
  } as never);
  const context = (sessionId: string, overrides: Partial<ToolContext> = {}): ToolContext => ({
    sessionId,
    projectId: "project",
    runId: "run",
    workspacePath: process.cwd(),
    signal: lifetime.signal,
    ...overrides,
  });
  const open = (owner: ToolContext, panelResource?: string) => control.open(
    {}, owner, false, panelResource,
    { name: "Same terminal title", executable: process.execPath, args: [], cwd: owner.workspacePath },
  );
  const focus = (owner: ToolContext, tabId: string, targetTabId: string) => control.focusReference(
    { source: { tabId }, reference: terminalReference(targetTabId) },
    owner,
  );
  const connect = (owner: ToolContext, connection: object) => sessionConnections.set(owner.sessionId, connection);
  const disconnect = (connection: object) => disconnected.add(connection);
  return { connect, disconnect, control, context, focus, open, panels };
}

it("focuses the exact terminal in the same conversation instead of a same-title tab", async () => {
  const f = fixture();
  const conversation = f.context("conversation");
  const target = await f.open(conversation);
  const source = await f.open(conversation);
  expect(target.title).toBe(source.title);
  expect(f.control.list(conversation).activeTabId).toBe(source.tabId);

  await expect(f.focus(conversation, source.tabId, target.tabId)).resolves.toEqual({ opened: true });

  expect(f.panels.open).toHaveBeenCalledOnce();
  expect(f.panels.open).toHaveBeenCalledWith(terminalPanel, JSON.stringify({ tabId: target.tabId }), conversation);
  expect(f.control.list(conversation).activeTabId).toBe(target.tabId);
});

it("does not select a same-conversation target that closes while opening its pane", async () => {
  const f = fixture();
  const conversation = f.context("conversation");
  const target = await f.open(conversation);
  const source = await f.open(conversation);
  let activeDuringOpen: string | null = null;
  f.panels.open.mockImplementationOnce(async () => {
    activeDuringOpen = f.control.list(conversation).activeTabId;
    await f.control.close({ tabId: target.tabId }, conversation);
  });

  await expect(f.focus(conversation, source.tabId, target.tabId)).rejects.toThrow("Terminal reference unavailable");

  expect(f.panels.open).toHaveBeenCalledOnce();
  expect(activeDuringOpen).toBe(source.tabId);
  expect(f.control.list(conversation).activeTabId).toBe(source.tabId);
});

it("reveals the original pane resource in its owning conversation", async () => {
  const f = fixture();
  const sourceOwner = f.context("origin");
  const targetOwner = f.context("target");
  const originalPane = JSON.stringify({ agentLaunchTicket: "original-agent-launch" });
  const target = await f.open(targetOwner, originalPane);
  const otherTab = await f.open(targetOwner);
  const source = await f.open(sourceOwner);
  expect(f.control.list(targetOwner).activeTabId).toBe(otherTab.tabId);

  await expect(f.focus(sourceOwner, source.tabId, target.tabId)).resolves.toEqual({ opened: true });

  expect(f.panels.reveal).toHaveBeenCalledExactlyOnceWith(
    terminalPanel, originalPane, sourceOwner,
    { sessionId: targetOwner.sessionId, assertAvailable: expect.any(Function) },
  );
  expect(f.panels.open).not.toHaveBeenCalled();
  expect(f.control.list(targetOwner).activeTabId).toBe(target.tabId);
  expect(f.control.list(sourceOwner).activeTabId).toBe(source.tabId);
});

it("rechecks the target before revealing it after asynchronous navigation validation", async () => {
  const f = fixture();
  const sourceOwner = f.context("origin");
  const targetOwner = f.context("target");
  const source = await f.open(sourceOwner);
  const target = await f.open(targetOwner);
  const replacement = await f.open(targetOwner);
  let resume!: () => void;
  const ready = new Promise<void>((resolve) => { resume = resolve; });
  const dispatched = vi.fn();
  f.panels.reveal.mockImplementationOnce(async (_id, _resource, _context, destination) => {
    await ready;
    destination.assertAvailable();
    dispatched();
  });

  const focusing = f.focus(sourceOwner, source.tabId, target.tabId);
  const rejected = expect(focusing).rejects.toThrow();
  expect(f.panels.reveal).toHaveBeenCalledOnce();
  await f.control.close({ tabId: target.tabId }, targetOwner);
  resume();
  await rejected;

  expect(dispatched).not.toHaveBeenCalled();
  expect(f.control.list(targetOwner).activeTabId).toBe(replacement.tabId);
});

it("rejects terminal references outside the target's registered workspace or after the tab closes", async () => {
  const f = fixture();
  const sourceOwner = f.context("origin");
  const targetOwner = f.context("target");
  const source = await f.open(sourceOwner);
  const target = await f.open(targetOwner);
  const otherProject = await f.open(f.context("elsewhere", { projectId: "separate-project" }));
  const otherWorktree = await f.open(f.context("worktree", { workspacePath: tmpdir() }));
  await f.control.close({ tabId: target.tabId }, targetOwner);

  for (const unavailable of [target.tabId, otherProject.tabId, otherWorktree.tabId, randomUUID()]) {
    await expect(f.focus(sourceOwner, source.tabId, unavailable)).rejects.toThrow();
  }
  expect(f.panels.open).not.toHaveBeenCalled();
  expect(f.panels.reveal).not.toHaveBeenCalled();
  expect(f.control.list(sourceOwner).activeTabId).toBe(source.tabId);
});

it("rejects a source terminal that belongs to another conversation", async () => {
  const f = fixture();
  const sourceOwner = f.context("origin");
  const targetOwner = f.context("target");
  const source = await f.open(sourceOwner);
  const target = await f.open(targetOwner);

  await expect(f.focus(targetOwner, source.tabId, target.tabId)).rejects.toThrow();

  expect(f.panels.open).not.toHaveBeenCalled();
  expect(f.panels.reveal).not.toHaveBeenCalled();
});

it("requires the original live SSH connection even when profile and path match", async () => {
  const f = fixture();
  const remoteWorkspace = { workspacePath: "ssh://development/worktree" };
  const conversation = f.context("conversation", remoteWorkspace);
  const originalConnection = {};
  f.connect(conversation, originalConnection);
  const source = await f.open(conversation);
  const target = await f.open(conversation);

  await expect(f.focus(conversation, source.tabId, target.tabId)).resolves.toEqual({ opened: true });
  expect(f.panels.open).toHaveBeenCalledWith(terminalPanel, JSON.stringify({ tabId: target.tabId }), conversation);
  f.panels.open.mockClear();

  const differentConnection = {};
  f.connect(conversation, differentConnection);
  const otherTab = await f.open(conversation);
  await expect(f.focus(conversation, source.tabId, otherTab.tabId)).rejects.toThrow();

  f.disconnect(originalConnection);
  await expect(f.focus(conversation, source.tabId, target.tabId)).rejects.toThrow();
  await expect(f.focus(conversation, otherTab.tabId, target.tabId)).rejects.toThrow();
  expect(f.panels.open).not.toHaveBeenCalled();

  const currentTab = await f.open(conversation);
  await expect(f.focus(conversation, otherTab.tabId, currentTab.tabId)).resolves.toEqual({ opened: true });
  expect(f.panels.open).toHaveBeenCalledWith(terminalPanel, JSON.stringify({ tabId: currentTab.tabId }), conversation);
});

it("sends the clicked reference and source tab through the terminal actions menu", async () => {
  const sourceId = randomUUID();
  const target = { kind: "terminal", reference: terminalReference(randomUUID()) } as const;
  const execute = vi.fn().mockResolvedValueOnce({ opened: true }).mockRejectedValueOnce(
    new Error("internal terminal details"),
  );
  const menu = vi.fn(async () => "terminal");
  const toast = vi.fn(async () => {});
  const terminal = { hasSelection: () => false, focus() {} } as Terminal;
  const show = createTerminalLinkActions(
    terminal,
    { command: { execute }, menu: { show: menu, dismiss() {} }, toast: { show: toast } } as never,
    { writeText: vi.fn() },
    () => ({
      tabId: sourceId,
      locale: "zh-CN",
      clickBehavior: "actions",
      middleClickBehavior: "none",
      browserPreference: { openInYomni: true, shiftOpensOther: true },
    }),
  );
  const click = { type: "click", button: 0, clientX: 10, clientY: 20, preventDefault: vi.fn() } as unknown as MouseEvent;

  await show.activate(click, target);
  expect(menu).toHaveBeenCalledWith(expect.objectContaining({
    items: [expect.objectContaining({ id: "terminal" }), expect.objectContaining({ id: "copyReference" })],
  }));
  expect(execute).toHaveBeenCalledExactlyOnceWith(terminalReferenceFocusCommand, {
    source: { tabId: sourceId }, reference: target.reference,
  });
  expect(toast).not.toHaveBeenCalled();

  await show.activate(click, target);
  expect(toast).toHaveBeenCalledExactlyOnceWith({
    text: "无法切换到该终端，请确认它仍在当前工作区中打开。", level: "error",
  });
});
