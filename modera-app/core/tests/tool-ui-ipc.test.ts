import { it, expect, vi } from "vitest";
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) },
}));
import { ipcMain } from "electron";
import { registerPluginUiIpc } from "../apps/desktop/src/main/ipc/register-plugin-ui-ipc";
import type { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import type { ProjectService } from "../apps/desktop/src/main/projects/project-service";
import type { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import type { ApprovalService } from "../apps/desktop/src/main/tools/approval-service";
import type { ToolExecutor } from "../packages/agent-host/src/tool-executor";
import type { ChatMessage, ToolCall, SessionId } from "@modera/contracts";
it("allows project panels without a conversation and rejects cross-project session binding", async () => {
  const render = vi.fn(async () => ({ title: "Panel", children: [] }));
  const request = registerPluginUiIpc(
    {
      uiList: () => [
        { id: "small.panel", slot: "panel", scope: "project", owner: "small" },
      ],
      uiRequest: render,
      configurationDirectory: async () => "D:/project",
      onUiChanged() {},
    } as unknown as PluginService,
    {
      get: (id: string) => ({ id }),
      workspacePath: () => "D:/project",
    } as unknown as ProjectService,
    {
      get: async () => ({ projectId: "other" }),
    } as unknown as ConversationService,
    { list: () => [] } as unknown as ApprovalService,
    {} as ToolExecutor,
  );
  await request({
    id: "small.panel",
    projectId: "project",
    sessionId: "",
    locale: "zh-CN",
  });
  expect(render).toHaveBeenCalledOnce();
  await expect(
    request({
      id: "small.panel",
      projectId: "project",
      sessionId: "11111111-1111-4111-8111-111111111111",
      locale: "zh-CN",
    }),
  ).rejects.toThrow("Conversation unavailable");
});
it("allows project environment slots without allocating a conversation or requiring a slash command", async () => {
  const render = vi.fn(async () => ({ title: "Environment", children: [] }));
  const getConversation = vi.fn();
  const request = registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "environment.config",
          slot: "composer.environment",
          owner: "environment",
        },
      ],
      uiRequest: render,
      onUiChanged() {},
    } as unknown as PluginService,
    {
      get: (id: string) => ({ id }),
      workspacePath: () => "D:/project",
    } as unknown as ProjectService,
    { get: getConversation } as unknown as ConversationService,
    { list: () => [] } as unknown as ApprovalService,
    {} as ToolExecutor,
  );
  const input = {
    id: "environment.config",
    projectId: "project",
    sessionId: "",
    locale: "zh-CN",
  };
  await request(input);
  expect(render).toHaveBeenCalledOnce();
  expect(getConversation).not.toHaveBeenCalled();
  await expect(
    request({ ...input, sessionId: "11111111-1111-4111-8111-111111111111" }),
  ).rejects.toThrow("Invalid project workbench");
});
it("task conversation workbenches use the persisted owner, project and task identity", async () => {
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const source = {
    owner: "plugin",
    workbenchId: "plugin.board",
    taskId: "actual-task",
    projectId: "actual-project",
  };
  let conversation: Record<string, unknown> = {
    id: sessionId,
    projectId: source.projectId,
    scheduledSource: source,
    delegateExecution: {},
  };
  const render = vi.fn(async () => ({ title: "Task", children: [] }));
  const request = registerPluginUiIpc(
    {
      composerList: () => [],
      uiList: () => [
        { id: "plugin.board", slot: "workbench", owner: "plugin" },
      ],
      uiRequest: render,
      onUiChanged: () => {},
    } as unknown as PluginService,
    {
      get: (id: string) => ({ id }),
      ensureWorkspace: async () => "D:/actual-project",
      workspacePath: () => "D:/actual-project",
    } as unknown as ProjectService,
    {
      get: async () => conversation,
      workspaceSession: async () => sessionId,
    } as unknown as ConversationService,
    { list: () => [] } as unknown as ApprovalService,
    {} as ToolExecutor,
  );
  const input = {
    id: "plugin.board",
    sessionId,
    locale: "en",
    resource: "forged-task",
  };
  await request(input);
  expect(render).toHaveBeenLastCalledWith(
    expect.objectContaining({ resource: source.taskId }),
    expect.objectContaining({ projectId: source.projectId, sessionId }),
  );
  await expect(
    request({ ...input, projectId: "foreign-project" }),
  ).rejects.toThrow("Invalid project workbench");
  for (const patch of [
    { delegateExecution: undefined },
    { delegationSource: { parentSessionId: "parent" } },
    { scheduledSource: { ...source, owner: "foreign" } },
    { scheduledSource: { ...source, workbenchId: "foreign.board" } },
    { scheduledSource: { ...source, projectId: "foreign-project" } },
    { scheduledSource: undefined },
  ]) {
    conversation = {
      id: sessionId,
      projectId: source.projectId,
      scheduledSource: source,
      delegateExecution: {},
      ...patch,
    };
    await expect(request(input)).rejects.toThrow("Invalid task conversation");
  }
  expect(render).toHaveBeenCalledTimes(1);
});
it("handles streamed/persisting/failed results without trusting renderer data or invoking a success renderer", async () => {
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const call: ToolCall = {
    id: "call",
    name: "web_search",
    input: { query: "actual" },
  };
  let active: ToolCall | undefined;
  let taskWorkspacePath: string | undefined;
  const messages: ChatMessage[] = [];
  const render = vi.fn(async () => ({ title: "success", children: [] }));
  const plugins = {
    uiList: () => [
      { id: "plugin.result", slot: "tool.result", toolNames: ["web_search"] },
    ],
    uiRequest: render,
    onUiChanged: () => {},
  } as unknown as PluginService;
  const request = registerPluginUiIpc(
    plugins,
    {
      get: () => ({ id: "p", path: "D:/fixture" }),
      ensureWorkspace: async () => "D:/fixture",
      workspacePath: () => "D:/fixture",
    } as unknown as ProjectService,
    {
      get: async () => ({
        id: sessionId,
        projectId: "p",
        messages,
        ...(taskWorkspacePath
          ? {
              scheduledSource: {
                owner: "plugin",
                taskId: "task",
                workbenchId: "plugin.board",
                projectId: "p",
                workspace: { kind: "git-worktree", path: taskWorkspacePath },
              },
            }
          : {}),
      }),
      workspaceSession: async (id: SessionId) => id,
    } as unknown as ConversationService,
    { list: () => [] } as unknown as ApprovalService,
    {
      activeCall: () => active,
      completedCall: () => undefined,
    } as unknown as ToolExecutor,
  );
  const input = {
    id: "plugin.result",
    toolCallId: "call",
    sessionId,
    locale: "en",
    tool: {
      name: "web_search",
      input: { query: "forged" },
      result: '{"results":[]}',
    },
  };
  expect(await request(input)).toMatchObject({
    title: "Waiting for tool result",
    live: true,
    children: [{ type: "progress" }],
  });
  expect(render).not.toHaveBeenCalled();
  await expect(request({ ...input, action: { id: "write" } })).rejects.toThrow(
    "before execution",
  );
  active = call;
  taskWorkspacePath = "D:/task-worktree";
  await request(input);
  expect(render).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tool: { name: "web_search", input: { query: "actual" } },
    }),
    expect.objectContaining({ workspacePath: "D:/task-worktree" }),
  );
  active = undefined;
  expect(await request(input)).toMatchObject({
    title: "Waiting for tool result",
    live: true,
    children: [{ type: "progress" }],
  });
  messages.push({
    id: "assistant",
    role: "assistant",
    content: "",
    toolCalls: [call],
    createdAt: "now",
  });
  await request(input);
  expect(render).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tool: { name: "web_search", input: { query: "actual" } },
    }),
    expect.anything(),
  );
  await expect(request({ ...input, action: { id: "write" } })).rejects.toThrow(
    "before execution",
  );
  messages.push({
    id: "result",
    role: "tool",
    toolCallId: "call",
    content: '{"error":"connect ETIMEDOUT"}',
    createdAt: "now",
  });
  render.mockClear();
  expect(await request(input)).toMatchObject({
    title: "Tool failed",
    children: [{ text: "connect ETIMEDOUT" }],
  });
  expect(render).not.toHaveBeenCalled();
  await expect(request({ ...input, action: { id: "write" } })).rejects.toThrow(
    "after failure",
  );
  active = { ...call, name: "another_tool" };
  await expect(request(input)).rejects.toThrow("does not own");
});

it("host panels bind commands and slot requests to their instance and revoke pending work", async () => {
  let lastSignal: AbortSignal | undefined;
  const uiRequest = vi.fn(async (request, context) => {
    lastSignal = context.signal;
    return {
      title: "Files",
      children: [],
      data: { ready: true },
    };
  });
  const uiCommand = vi.fn(async (request, context) => {
    lastSignal = context.signal;
    return "done";
  });
  const slotCall = vi.fn(async () => "checked");
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "files.panel",
          owner: "files",
          slot: "panel",
          hostRenderer: "main",
          commands: ["files.read"],
          actionLimits: { maxValueChars: 5000 },
        },
      ],
      hostRenderer: async () => "module",
      configurationDirectory: async () => "D:/a",
      uiRequest,
      uiCommand,
      slotCall,
      onUiChanged() {},
    } as unknown as PluginService,
    { get: (id: string) => ({ id }) } as unknown as ProjectService,
    { get: async () => ({ projectId: "a" }) } as unknown as ConversationService,
    { list: () => [] } as unknown as ApprovalService,
    {} as ToolExecutor,
  );
  const handler = (name: string) =>
    vi
      .mocked(ipcMain.handle)
      .mock.calls.filter((call) => call[0] === name)
      .at(-1)![1];
  const sender = {
    id: 10,
    mainFrame: {},
    once: vi.fn(),
    on: vi.fn(),
    isDestroyed: () => false,
  };
  const event = {
    sender,
    senderFrame: sender.mainFrame,
  } as unknown as Electron.IpcMainInvokeEvent;
  const opened = await handler("plugins:host-panel-open")(event, {
    id: "files.panel",
    projectId: "a",
    sessionId: "",
    locale: "en",
    resource: JSON.stringify({ path: "D:/b" }),
  });
  const call = (operation: string, input?: unknown) =>
    handler("plugins:host-panel-call")(event, {
      token: opened.token,
      operation,
      input,
    });
  uiRequest.mockClear();
  await expect(
    call("pal.commands.execute", {
      id: "files.read",
      input: { path: "test.txt" },
    }),
  ).resolves.toBe("done");
  expect(uiRequest).not.toHaveBeenCalled();
  expect(uiCommand.mock.calls.at(-1)![0].resource).toBe(
    JSON.stringify({ path: "D:/b" }),
  );
  await expect(
    call("pal.commands.execute", { id: "review.inspect", input: {} }),
  ).rejects.toThrow("not admitted");
  await expect(
    call("slots", {
      operation: "mount",
      slot: "files.menu",
      context: { file: { relativePath: "test.txt" } },
    }),
  ).resolves.toBe("checked");
  expect(slotCall.mock.calls[0]?.slice(0, 2)).toEqual([
    `host:${opened.token}`,
    "files",
  ]);
  await expect(
    call("slots", {
      operation: "mount",
      slot: "files.menu",
      context: {},
      owner: "forged",
    }),
  ).rejects.toThrow();
  const signal = lastSignal!;
  await call("suspend");
  expect(signal.aborted).toBe(true);
  await expect(
    call("pal.commands.execute", { id: "files.read", input: {} }),
  ).rejects.toThrow("inactive");
  await call("resume");
  await expect(
    call("pal.commands.execute", { id: "files.read", input: {} }),
  ).resolves.toBe("done");
  await call("close");
  await expect(call("resume")).rejects.toThrow("closed");
});
