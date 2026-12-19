import { nativeWorkspaceFixture } from "./fixtures/native-workspace";
import { it, expect, vi } from "vitest";
import { unwrapHostPanelReply } from "../src/shared/host-panel-transport";
import { unwrapHostResult } from "@yomni/contracts";
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => [],
    fromWebContents: () => ({
      on: vi.fn(),
      isVisible: () => true,
      isMinimized: () => false,
    }),
  },
}));
import { ipcMain } from "electron";
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";
import type { PluginService } from "../src/main/plugins/plugin-service";
import type { ProjectAccess as ProjectService } from "../../../tools/test-fixtures/project-client";
import type { ConversationService } from "../src/main/services/conversation-service";
import type { ToolApprovalClient } from "../../../tools/test-fixtures/desktop-tools-client";
import type { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
type ToolPresentationClient = Pick<AgentToolsClient, "view">;
import type { ChatMessage, ToolCall, SessionId } from "@yomni/contracts";
it("selects an admitted message entry without accepting arbitrary renderer names", async () => {
  const descriptor = {
    id: "example.panel", owner: "example", slot: "yomni.ui.panel",
    hostRenderer: "full", messagePresentation: true, messageRenderer: "summary" as string | undefined,
  };
  const read = vi.fn(async (_owner: string, _project: string, name: string) => name);
  registerPluginUiIpc({
    uiList: () => [descriptor],
    hostRenderer: read,
    onUiChanged() {},
  } as unknown as PluginService, {} as ToolPresentationClient);
  const load = vi.mocked(ipcMain.handle).mock.calls.filter(([id]) => id === "plugins:host-renderer").at(-1)![1];
  const sender = { mainFrame: {} };
  const event = { sender, senderFrame: sender.mainFrame } as unknown as Electron.IpcMainInvokeEvent;
  const input = { id: descriptor.id, projectId: "project" };
  await expect(load(event, input)).resolves.toBe("full");
  await expect(load(event, { ...input, presentation: "message" })).resolves.toBe("summary");
  expect(read).toHaveBeenLastCalledWith("example", "project", "summary");
  await expect(load(event, { ...input, messageRenderer: "other" })).rejects.toThrow();
  descriptor.messageRenderer = undefined;
  await expect(load(event, { ...input, presentation: "message" })).resolves.toBe("full");
  descriptor.messagePresentation = false;
  await expect(load(event, { ...input, presentation: "message" })).rejects.toThrow("unavailable");
  expect(read).toHaveBeenCalledTimes(3);
});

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
          slot: "yomni.ui.workbench",
          hostRenderer: "main",
        },
      ],
      hostRenderer: async () => "module",
      hostRendererAsset: read,
      configurationDirectory: async () => undefined,
      resourceSignal: () => new AbortController().signal,
      uiRequest: render,
      onUiChanged() {},
    } as unknown as PluginService,
    {} as ToolPresentationClient,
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
  await expect(call("action", { id: "save" })).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(call("read-asset", "pdf.worker.js")).rejects.toMatchObject({
    name: "AbortError",
  });
});
it("binds sandbox documents to a declared panel lease and releases them when its plugin is disabled", async () => {
  let enabled = true,
    admitted = true;
  let changed: (event: { owner: string }) => void = () => {};
  const documents = {
    open: vi.fn(() => ({ url: "yomni-sandbox-document://fixture/index.html" })),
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
                slot: "yomni.ui.panel",
                hostRenderer: "main",
                sandboxDocuments: admitted,
              },
            ]
          : [],
      hostRenderer: async () => "module",
      configurationDirectory: async () => undefined,
      resourceSignal: () => new AbortController().signal,
      uiRequest: async () => ({ title: "Document", children: [] }),
      onUiChanged: (listener: typeof changed) => {
        changed = listener;
      },
    } as unknown as PluginService,
    {} as ToolPresentationClient,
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
    url: "yomni-sandbox-document://fixture/index.html",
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
  await expect(call("document-open", "x")).rejects.toMatchObject({
    name: "AbortError",
  });
});
it("allows project panels without a conversation and rejects cross-project session binding", async () => {
  const workspaces = await nativeWorkspaceFixture();
  const render = vi.fn(async () => ({ title: "Panel", children: [] }));
  const request = registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "small.panel",
          slot: "yomni.ui.panel",
          scope: "project",
          owner: "small",
        },
      ],
      uiRequest: render,
      configurationDirectory: async () => "D:/project",
      onUiChanged() {},
    } as unknown as PluginService,
    {} as ToolPresentationClient,
    undefined,
    undefined,
    workspaces.contexts,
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
  ).rejects.toThrow("conversation is unavailable");
});
it("allows project environment slots without allocating a conversation or requiring a slash command", async () => {
  const workspaces = await nativeWorkspaceFixture();
  const render = vi.fn(async () => ({ title: "Environment", children: [] }));
  const request = registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "environment.config",
          slot: "yomni.composer.environment",
          owner: "environment",
        },
      ],
      uiRequest: render,
      onUiChanged() {},
    } as unknown as PluginService,
    {} as ToolPresentationClient,
    undefined,
    undefined,
    workspaces.contexts,
  );
  const input = {
    id: "environment.config",
    projectId: "project",
    sessionId: "",
    locale: "zh-CN",
  };
  await request(input);
  expect(render).toHaveBeenCalledOnce();
  expect(await workspaces.owner.domainClient.catalog()).toEqual([]);
  await expect(
    request({ ...input, sessionId: "11111111-1111-4111-8111-111111111111" }),
  ).rejects.toThrow("conversation is unavailable");
});
it("transports explicit workbench resources with canonical context and leaves task routing to the consumer", async () => {
  const workspaces = await nativeWorkspaceFixture();
  const conversation = await workspaces.create("actual-project");
  const render = vi.fn(async (_request: unknown, _context: unknown) => ({
    title: "Task",
    children: [],
  }));
  const request = registerPluginUiIpc(
    {
      uiList: () => [
        { id: "plugin.board", slot: "yomni.ui.workbench", owner: "plugin" },
      ],
      uiRequest: render,
      onUiChanged() {},
    } as never,
    {} as never,
    undefined,
    undefined,
    workspaces.contexts,
  );
  const input = {
    id: "plugin.board",
    sessionId: conversation.id,
    locale: "en",
    resource: "actual-task",
  };
  await request(input);
  expect(render).toHaveBeenLastCalledWith(
    expect.objectContaining({ resource: "actual-task" }),
    expect.objectContaining({
      projectId: "actual-project",
      sessionId: conversation.id,
    }),
  );
  await expect(
    request({ ...input, projectId: "foreign-project" }),
  ).rejects.toThrow("Conversation scope changed");
  const { resource: _resource, ...withoutResource } = input;
  await request(withoutResource);
  expect(render.mock.lastCall![0]).not.toHaveProperty("resource");
  expect(render).toHaveBeenCalledTimes(2);
});

it("rejects direct tool-result requests in favor of source-bound unified slots", async () => {
  const render = vi.fn();
  const request = registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.result",
          slot: "yomni.tool.result",
          toolNames: ["web_search"],
        },
      ],
      uiRequest: render,
      onUiChanged() {},
    } as never,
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
          slot: "yomni.ui.panel",
          hostRenderer: "main",
          commands: ["files.read"],
          actionLimits: { maxValueChars: 5000 },
        },
      ],
      hostRenderer: async () => "module",
      configurationDirectory: async () => "D:/a",
      resourceSignal: () => new AbortController().signal,
      uiRequest,
      uiCommand,
      slotCall,
      onUiChanged() {},
    } as unknown as PluginService,
    {} as ToolPresentationClient,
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
  const callSlots = (input: unknown) =>
    call("slots", input).then(unwrapHostResult);
  uiRequest.mockClear();
  await expect(
    call("yomni.command.execute", {
      id: "files.read",
      input: { path: "test.txt" },
    }),
  ).resolves.toBe("done");
  expect(uiRequest).not.toHaveBeenCalled();
  expect(uiCommand.mock.calls.at(-1)![0].resource).toBe(
    JSON.stringify({ path: "D:/b" }),
  );
  await expect(
    call("yomni.command.execute", { id: "review.inspect", input: {} }),
  ).rejects.toThrow("not admitted");
  await expect(
    callSlots({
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
    callSlots({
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
    call("yomni.command.execute", { id: "files.read", input: {} }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await call("resume");
  await expect(
    call("yomni.command.execute", { id: "files.read", input: {} }),
  ).resolves.toBe("done");
  await call("close");
  await expect(call("resume")).rejects.toMatchObject({ name: "AbortError" });
});

it("coalesces concurrent workspace reads only within the same window lifetime and scope", async () => {
  const context = vi.fn(async (scope) => scope);
  const render = vi.fn(async () => ({ children: [] }));
  const request = registerPluginUiIpc({
    uiList: () => [{ id: "sample.panel", slot: "yomni.ui.panel", owner: "sample" }],
    uiRequest: render,
    onUiChanged() {},
  } as unknown as PluginService, {} as ToolPresentationClient, undefined, undefined, { context });
  const signal = new AbortController().signal;
  const input = { id: "sample.panel", sessionId: "", projectId: "one", locale: "en" };
  await Promise.all([
    request(input, signal), request(input, signal),
    request({ ...input, projectId: "two" }, signal),
    request(input, new AbortController().signal),
  ]);
  expect(context).toHaveBeenCalledTimes(3);
  expect(render).toHaveBeenCalledTimes(4);
  await request(input, signal);
  expect(context).toHaveBeenCalledTimes(4);

  // Actions form a barrier, including for reads already in flight.
  await Promise.all([
    request(input, signal),
    request({ ...input, action: { id: "save" } }, signal),
    request(input, signal),
  ]);
  expect(context).toHaveBeenCalledTimes(7);

  context.mockRejectedValueOnce(new Error("unavailable"));
  const failed = await Promise.allSettled([request(input, signal), request(input, signal)]);
  expect(failed.map((result) => result.status)).toEqual(["rejected", "rejected"]);
  await request(input, signal);
  expect(context).toHaveBeenCalledTimes(9);
  const closed = new AbortController();
  closed.abort();
  await expect(request(input, closed.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(context).toHaveBeenCalledTimes(9);
});
