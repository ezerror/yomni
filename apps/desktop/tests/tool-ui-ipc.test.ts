import { it, expect, vi } from "vitest";
import { unwrapHostPanelReply } from "../src/shared/host-panel-transport";
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) },
}));
import { ipcMain } from "electron";
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";
import type { PluginService } from "../src/main/plugins/plugin-service";
import type { ProjectAccess as ProjectService } from "../src/main/projects/project-client";
import type { ConversationService } from "../src/main/services/conversation-service";
import type { ApprovalService } from "../src/main/tools/approval-service";
import type { ToolExecutor } from "../../../packages/agent-host/src/tool-executor";
import type { ChatMessage, ToolCall, SessionId } from "@anypal/contracts";
it("binds host workbench actions and assets to its lease and revokes both when closed", async () => {
  const render = vi.fn(async () => ({ title: "Workbench", children: [] }));
  const read = vi.fn(async () => ({
    body: new Uint8Array([1, 2, 3]),
    mime: "text/javascript",
  }));
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.host.page",
          owner: "example.host",
          slot: "pal.ui.workbench",
          hostRenderer: "main",
        },
      ],
      hostRenderer: async () => "module",
      hostRendererAsset: read,
      configurationDirectory: async () => undefined,
      uiRequest: render,
      onUiChanged() {},
    } as unknown as PluginService,
    { get: (id: string) => ({ id }) } as ProjectService,
    {} as ConversationService,
    {} as ApprovalService,
    {} as ToolExecutor,
  );
  const handler = (name: string) =>
    vi
      .mocked(ipcMain.handle)
      .mock.calls.filter((call) => call[0] === name)
      .at(-1)![1];
  const sender = {
    id: 29,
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
    id: "example.host.page",
    projectId: "p",
    sessionId: "",
    locale: "zh-CN",
  });
  expect(opened.slot).toBe("workbench");
  const call = (operation: string, input?: unknown) =>
    handler("plugins:host-panel-call")(event, {
      token: opened.token,
      operation,
      input,
    }).then(unwrapHostPanelReply);
  await call("action", { id: "save", value: "x".repeat(10000) });
  expect(render).toHaveBeenLastCalledWith(
    expect.objectContaining({
      id: "example.host.page",
      projectId: "p",
      sessionId: "",
      action: { id: "save", value: expect.any(String) },
    }),
    expect.objectContaining({ projectId: "p" }),
  );
  expect(await call("read-asset", "pdf.worker.js")).toEqual({
    bytes: new Uint8Array([1, 2, 3]),
    mime: "text/javascript",
  });
  expect(read).toHaveBeenCalledWith(
    "example.host",
    "p",
    "main",
    "pdf.worker.js",
  );
  await expect(
    call("action", { id: "save", projectId: "other" }),
  ).rejects.toThrow();
  await call("close");
  await expect(call("action", { id: "save" })).rejects.toThrow("closed");
  await expect(call("read-asset", "pdf.worker.js")).rejects.toThrow("closed");
});
it("binds sandbox documents to a declared panel lease and releases them when its plugin is disabled", async () => {
  let enabled = true,
    admitted = true;
  let changed: (event: { owner: string }) => void = () => {};
  const documents = {
    open: vi.fn(() => ({ url: "pal-sandbox-document://fixture/index.html" })),
    release: vi.fn(),
    consume: vi.fn(() => true),
  };
  registerPluginUiIpc(
    {
      uiList: () =>
        enabled
          ? [
              {
                id: "sample.content",
                owner: "sample",
                slot: "pal.ui.panel",
                hostRenderer: "main",
                sandboxDocuments: admitted,
              },
            ]
          : [],
      hostRenderer: async () => "module",
      configurationDirectory: async () => undefined,
      uiRequest: async () => ({ title: "Document", children: [] }),
      onUiChanged: (listener: typeof changed) => {
        changed = listener;
      },
    } as unknown as PluginService,
    { get: (id: string) => ({ id }) } as unknown as ProjectService,
    {} as ConversationService,
    {} as ApprovalService,
    {} as ToolExecutor,
    undefined,
    undefined,
    documents as never,
  );
  const handler = (name: string) =>
    vi
      .mocked(ipcMain.handle)
      .mock.calls.filter((call) => call[0] === name)
      .at(-1)![1];
  const sender = {
    id: 19,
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
    id: "sample.content",
    projectId: "p",
    sessionId: "",
    locale: "en",
  });
  const call = (operation: string, input?: unknown, caller = event) =>
    handler("plugins:host-panel-call")(caller, {
      token: opened.token,
      operation,
      input,
    }).then(unwrapHostPanelReply);
  await expect(
    call("document-open", "<button>Example</button>"),
  ).resolves.toHaveProperty("url");
  expect(documents.open).toHaveBeenCalledWith(
    sender,
    opened.token,
    "<button>Example</button>",
  );
  const activation = {
    url: "pal-sandbox-document://fixture/index.html",
    bounds: { x: 0, y: 0, width: 100, height: 100 },
  };
  await expect(call("document-gesture", activation)).resolves.toBe(true);
  expect(documents.consume).toHaveBeenCalledWith(19, opened.token, activation);
  admitted = false;
  await expect(call("document-open", "x")).rejects.toThrow("unavailable");
  admitted = true;
  await expect(
    call("document-open", "x", {
      ...event,
      sender: { ...sender, id: 20 },
    } as never),
  ).rejects.toThrow("closed");
  enabled = false;
  changed({ owner: "sample" });
  expect(documents.release).toHaveBeenCalledWith(opened.token);
  await expect(call("document-open", "x")).rejects.toThrow("closed");
});
it("allows project panels without a conversation and rejects cross-project session binding", async () => {
  const render = vi.fn(async () => ({ title: "Panel", children: [] }));
  const request = registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "small.panel",
          slot: "pal.ui.panel",
          scope: "project",
          owner: "small",
        },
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
          slot: "pal.composer.environment",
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
        { id: "plugin.board", slot: "pal.ui.workbench", owner: "plugin" },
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
it("rejects direct tool-result requests in favor of source-bound unified slots", async () => {
  const render = vi.fn();
  const request = registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.result",
          slot: "pal.tool.result",
          toolNames: ["web_search"],
        },
      ],
      uiRequest: render,
      onUiChanged() {},
    } as never,
    { get: () => ({ id: "p" }), workspacePath: () => "workspace" } as never,
    {
      get: async () => ({
        id: "11111111-1111-4111-8111-111111111111",
        projectId: "p",
      }),
    } as never,
    {} as never,
    {} as never,
  );
  await expect(
    request({
      id: "example.result",
      sessionId: "11111111-1111-4111-8111-111111111111",
      locale: "en",
      toolCallId: "call",
      tool: { name: "web_search", input: {}, result: "forged" },
    }),
  ).rejects.toThrow("unified slots");
  expect(render).not.toHaveBeenCalled();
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
          slot: "pal.ui.panel",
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
    }).then(unwrapHostPanelReply);
  uiRequest.mockClear();
  await expect(
    call("pal.command.execute", {
      id: "files.read",
      input: { path: "test.txt" },
    }),
  ).resolves.toBe("done");
  expect(uiRequest).not.toHaveBeenCalled();
  expect(uiCommand.mock.calls.at(-1)![0].resource).toBe(
    JSON.stringify({ path: "D:/b" }),
  );
  await expect(
    call("pal.command.execute", { id: "review.inspect", input: {} }),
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
    call("pal.command.execute", { id: "files.read", input: {} }),
  ).rejects.toThrow("inactive");
  await call("resume");
  await expect(
    call("pal.command.execute", { id: "files.read", input: {} }),
  ).resolves.toBe("done");
  await call("close");
  await expect(call("resume")).rejects.toThrow("closed");
});
