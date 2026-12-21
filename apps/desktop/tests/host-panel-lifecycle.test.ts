import { nativeWorkspaceFixture } from "./fixtures/native-workspace";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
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
import { unwrapHostPanelReply } from "../src/shared/host-panel-transport";
import { ServiceError } from "@yomni/plugin-host";

it("opens conversations through a live host workbench lease and preserves project scope", async () => {
  let allowed = false;
  const workspaces = await nativeWorkspaceFixture();
  const conversation = await workspaces.create("p");
  const other = await workspaces.create("other");
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.board",
          owner: "example",
          slot: "yomni.ui.workbench",
          hostRenderer: "fixture",
        },
      ],
      canSchedule: () => allowed,
      hostRenderer: async () => "",
      configurationDirectory: async () => undefined,
      resourceSignal: () => new AbortController().signal,
      uiRequest: async () => ({ title: "Tasks", children: [] }),
      onUiChanged() {},
    } as never,
    {} as never,
    undefined,
    undefined,
    workspaces.contexts,
  );
  const handler = (name: string) =>
    vi
      .mocked(ipcMain.handle)
      .mock.calls.slice()
      .reverse()
      .find(([id]) => id === name)![1];
  const sender = Object.assign(new EventEmitter(), {
    id: 3,
    mainFrame: {},
    isDestroyed: () => false,
    send: vi.fn(),
  });
  const event = { sender, senderFrame: sender.mainFrame } as never;
  const { token } = await handler("plugins:host-panel-open")(event, {
    id: "example.board",
    projectId: "p",
    sessionId: "",
    locale: "en",
  });
  const call = async (operation: string, input?: unknown) =>
    unwrapHostPanelReply(
      await handler("plugins:host-panel-call")(event, {
        token,
        operation,
        input,
      }),
    );
  await call("conversation-open", { sessionId: conversation.id });
  expect(sender.send).toHaveBeenCalledWith("surfaces:open-conversation", {
    projectId: "p",
    sessionId: conversation.id,
  });
  await expect(
    call("conversation-open", { sessionId: other.id }),
  ).rejects.toThrow("outside");
  allowed = true;
  await call("conversation-open", { sessionId: other.id });
  await call("close");
  await expect(
    call("conversation-open", { sessionId: conversation.id }),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("cancels late reads and actions after close while keeping foreign and unknown leases rejected", async () => {
  const release = vi.fn();
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.panel",
          owner: "example",
          slot: "yomni.ui.panel",
          hostRenderer: "fixture",
          sandboxDocuments: true,
        },
      ],
      hostRenderer: async () => "",
      configurationDirectory: async () => undefined,
      resourceSignal: () => new AbortController().signal,
      uiRequest: async () => ({ title: "Panel", children: [] }),
      onUiChanged() {},
    } as never,
    {} as never,
    undefined,
    { release } as never,
  );
  const handler = (name: string) =>
    vi
      .mocked(ipcMain.handle)
      .mock.calls.slice()
      .reverse()
      .find(([id]) => id === name)![1];
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = { sender, senderFrame: sender.mainFrame } as never;
  const call: ReturnType<typeof handler> = async (...args) =>
    unwrapHostPanelReply(await handler("plugins:host-panel-call")(...args));
  const closedTokens: string[] = [];
  for (let index = 0; index < 6; index++) {
    const { token } = await handler("plugins:host-panel-open")(event, {
      id: "example.panel",
      projectId: "p",
      sessionId: "",
      locale: "en",
    });
    closedTokens.push(token);
    await expect(
      call(event, { token, operation: "snapshot" }),
    ).resolves.toMatchObject({ title: "Panel" });
    const foreign = {
      sender: { ...sender, id: 2 },
      senderFrame: sender.mainFrame,
    } as never;
    await expect(
      call(foreign, { token, operation: "document-release", input: "url" }),
    ).rejects.toThrow("Host panel closed");
    await call(event, { token, operation: "close" });
    for (const id of ["yomni.host.interaction.list", "yomni.dialog.confirm"])
      await expect(
        call(event, {
          token,
          operation: "yomni.command.execute",
          input: { id, input: {} },
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
    for (const operation of ["suspend", "document-release", "close"])
      await expect(
        call(event, { token, operation, input: "url" }),
      ).resolves.toBeUndefined();
    for (const operation of ["resume", "snapshot"])
      await expect(call(event, { token, operation })).rejects.toMatchObject({
        name: "AbortError",
      });
    await expect(
      call(foreign, { token, operation: "snapshot" }),
    ).rejects.toThrow("Host panel closed");
  }
  sender.emit("destroyed");
  for (const token of closedTokens)
    await expect(call(event, { token, operation: "snapshot" })).rejects.toThrow(
      "Host panel closed",
    );
  expect(release).toHaveBeenCalledTimes(6);
});

it.each(["navigation", "destroyed", "suspend"])(
  "returns cancellation for requests interrupted by %s, without hiding backend failures",
  async (trigger) => {
    let rejectRequest: (error: unknown) => void = () => {};
    let started: () => void = () => {};
    let failureMode = false;
    const wait = (signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => {
        rejectRequest = reject;
        if (!failureMode)
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        started();
      });
    const plugins = {
      uiList: () => [
        {
          id: "example.panel",
          owner: "example",
          slot: "yomni.ui.panel",
          hostRenderer: "fixture",
          commands: ["example.read"],
        },
      ],
      hostRenderer: async () => "",
      configurationDirectory: async () => undefined,
      resourceSignal: () => new AbortController().signal,
      uiRequest: async () => ({ title: "Panel", children: [] }),
      uiCommand: (_request: unknown, context: { signal: AbortSignal }) =>
        wait(context.signal),
      publicSource: (_owner: string, context: { signal: AbortSignal }) => ({
        context,
      }),
      publicCall: (source: { context: { signal: AbortSignal } }) =>
        wait(source.context.signal),
      onUiChanged() {},
    };
    registerPluginUiIpc(plugins as never, {} as never);
    const handler = (name: string) =>
      vi
        .mocked(ipcMain.handle)
        .mock.calls.slice()
        .reverse()
        .find(([id]) => id === name)![1];
    let sender = Object.assign(new EventEmitter(), {
      id: 1,
      mainFrame: {},
      isDestroyed: () => false,
    });
    let event = { sender, senderFrame: sender.mainFrame } as never;
    const open = () => {
      sender = Object.assign(new EventEmitter(), {
        id: 1,
        mainFrame: {},
        isDestroyed: () => false,
      });
      event = { sender, senderFrame: sender.mainFrame } as never;
      return handler("plugins:host-panel-open")(event, {
        id: "example.panel",
        projectId: "p",
        sessionId: "",
        locale: "en",
      });
    };
    const call = handler("plugins:host-panel-call");
    const interrupt = async (token: string) => {
      if (trigger === "navigation")
        sender.emit("did-start-navigation", {}, "app://reload", false, true);
      else if (trigger === "destroyed") sender.emit("destroyed");
      else await call(event, { token, operation: "suspend" });
    };
    for (const id of ["example.read", "yomni.host.interaction.list"]) {
      const { token } = await open();
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const pending = call(event, {
        token,
        operation: "yomni.command.execute",
        input: { id, input: {} },
      });
      await ready;
      await interrupt(token);
      const reply = await pending;
      expect(reply).toEqual({ status: "cancelled" });
      expect(() => unwrapHostPanelReply(reply)).toThrow(
        expect.objectContaining({ name: "AbortError" }),
      );
      await call(event, { token, operation: "close" });
    }
    failureMode = true;
    const { token } = await open();
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = call(event, {
      token,
      operation: "yomni.command.execute",
      input: { id: "example.read", input: {} },
    });
    const failure = new DOMException("Backend failed", "AbortError");
    const rejected = expect(pending).rejects.toBe(failure);
    await ready;
    await interrupt(token);
    rejectRequest(failure);
    await rejected;
    await call(event, { token, operation: "close" });
  },
);

it("keeps plugin result objects separate from the cancellation envelope", () => {
  const value = { status: "cancelled", data: "plugin-owned value" };
  expect(unwrapHostPanelReply({ status: "ok", value })).toBe(value);
});

it.each(["abort", "deactivated"])(
  "cancels a panel's in-flight and late reads against its original provider generation (%s)",
  async (kind) => {
    let owner = new AbortController();
    let visible = true;
    let started!: () => void;
    let wait = false;
    let failure: Error | undefined;
    const plugins = {
      resourceSignal: () => owner.signal,
      uiList: () =>
        visible
          ? [
              {
                id: "example.panel",
                owner: "example",
                slot: "yomni.ui.panel",
                hostRenderer: "fixture",
              },
            ]
          : [],
      hostRenderer: async () => "",
      uiRequest: async (
        _request: unknown,
        context: { signal: AbortSignal },
      ) => {
        if (failure) throw failure;
        if (!wait) return { title: "Panel", children: [] };
        return new Promise((_resolve, reject) => {
          context.signal.addEventListener(
            "abort",
            () => reject(context.signal.reason),
            { once: true },
          );
          started();
        });
      },
      onUiChanged() {},
    };
    registerPluginUiIpc(plugins as never, {} as never);
    const handler = (name: string) =>
      vi
        .mocked(ipcMain.handle)
        .mock.calls.filter(([id]) => id === name)
        .at(-1)![1];
    const sender = Object.assign(new EventEmitter(), {
      id: 1,
      mainFrame: {},
      isDestroyed: () => false,
    });
    const event = { sender, senderFrame: sender.mainFrame } as never;
    const open = () =>
      handler("plugins:host-panel-open")(event, {
        id: "example.panel",
        sessionId: "",
        locale: "en",
      });
    const { token } = await open();
    wait = true;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const call = handler("plugins:host-panel-call");
    const pending = call(event, { token, operation: "snapshot" });
    await ready;
    owner.abort(
      kind === "deactivated"
        ? new ServiceError("CANCELLED", "PLUGIN_DEACTIVATED")
        : undefined,
    );
    expect(await pending).toEqual({ status: "cancelled" });
    visible = false;
    expect(await call(event, { token, operation: "snapshot" })).toEqual({
      status: "cancelled",
    });
    owner = new AbortController();
    visible = true;
    // Reinstalling the same plugin ID does not reconnect a stale panel token.
    expect(await call(event, { token, operation: "snapshot" })).toEqual({
      status: "cancelled",
    });
    await call(event, { token, operation: "close" });
    wait = false;
    const current = await open();
    failure = new ServiceError("UNAVAILABLE", "Real backend failure");
    await expect(
      call(event, { token: current.token, operation: "snapshot" }),
    ).rejects.toBe(failure);
    await call(event, { token: current.token, operation: "close" });
  },
);

it("preserves independent workspace identity across panel render, refresh and commands", async () => {
  const workspaces = await nativeWorkspaceFixture();
  const { conversation, path } = await workspaces.withWorkspace();
  const contexts: import("@yomni/contracts").ToolContext[] = [];
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.panel",
          owner: "example",
          slot: "yomni.ui.panel",
          hostRenderer: "fixture",
          commands: ["example.read"],
        },
      ],
      hostRenderer: async () => "",
      resourceSignal: () => new AbortController().signal,
      uiRequest: async (
        _request: unknown,
        context: import("@yomni/contracts").ToolContext,
      ) => {
        contexts.push(context);
        return { title: "Panel", children: [] };
      },
      uiCommand: async (
        _request: unknown,
        context: import("@yomni/contracts").ToolContext,
      ) => {
        contexts.push(context);
        return {};
      },
      onUiChanged() {},
    } as never,
    {} as never,
    undefined,
    undefined,
    workspaces.contexts,
  );
  const handler = (name: string) =>
    vi
      .mocked(ipcMain.handle)
      .mock.calls.filter(([id]) => id === name)
      .at(-1)![1];
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = { sender, senderFrame: sender.mainFrame } as never;
  const { token } = await handler("plugins:host-panel-open")(event, {
    id: "example.panel",
    sessionId: conversation.id,
    locale: "en",
  });
  await handler("plugins:host-panel-call")(event, {
    token,
    operation: "snapshot",
  });
  await handler("plugins:host-panel-call")(event, {
    token,
    operation: "yomni.command.execute",
    input: { id: "example.read", input: {} },
  });
  expect(contexts).toHaveLength(3);
  for (const context of contexts) {
    expect(context).not.toHaveProperty("projectId");
    expect(context.sessionId).toBe(conversation.id);
    expect(context.workspacePath).toBe(path);
  }
  await handler("plugins:host-panel-call")(event, {
    token,
    operation: "close",
  });
});

it("rechecks the admitted conversation and the current declaration before speculative render", async () => {
  const panel = {
    id: "example.preview", owner: "example", slot: "yomni.ui.panel",
    hostRenderer: "fixture", restoreVersion: 2, commands: ["show", "edit"],
    prepareOnRestore: { resources: true, commands: ["show", "edit"] },
  };
  let descriptor = panel;
  const uiRequest = vi.fn(async () => ({ title: "Preview", children: [] }));
  registerPluginUiIpc(
    {
      uiList: () => [descriptor], hostRenderer: async () => "",
      commandAvailable: (_owner: string, id: string) => id === "show",
      resourceSignal: () => new AbortController().signal,
      configurationDirectory: async () => undefined, uiRequest, onUiChanged() {},
    } as never,
    {} as never, undefined, undefined,
    { context: async () => ({ projectId: "p" }) } as never,
  );
  const handler = (name: string) =>
    vi.mocked(ipcMain.handle).mock.calls.slice().reverse().find(([id]) => id === name)![1];
  const sender = Object.assign(new EventEmitter(), {
    id: 14, mainFrame: {}, isDestroyed: () => false, send: vi.fn(),
  });
  const reply = vi.fn();
  const ticket = "9818f803-e732-4d7b-bc14-8839892cf1f5";
  Object.assign(sender.mainFrame, { send: reply });
  const event = { sender, senderFrame: sender.mainFrame } as never;
  const open = (projectId = "p") => handler("plugins:host-panel-open")(event, {
    id: panel.id, sessionId: "25f8a208-303f-4415-b7bd-4c7c78bf5420", locale: "en",
    preparation: { projectId, owner: panel.owner, version: 2 },
  }, ticket);
  await expect(open("foreign")).rejects.toThrow("background restore");
  for (const change of [
    { owner: "other" }, { prepareOnRestore: undefined }, { restoreVersion: 3 },
    { scope: "project" }, { nativeCapabilities: ["terminal"] }, { sandboxDocuments: true },
  ]) {
    descriptor = { ...panel, ...change } as typeof panel;
    await expect(open()).rejects.toThrow("background restore");
  }
  expect(uiRequest).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
  descriptor = panel;
  const { token, preparedCommands } = await open();
  expect(reply).toHaveBeenCalledExactlyOnceWith("plugins:panel-resources-admitted", ticket);
  expect(reply.mock.invocationCallOrder[0]).toBeLessThan(uiRequest.mock.invocationCallOrder[0]!);
  expect(preparedCommands).toEqual(["show"]);
  expect(uiRequest).toHaveBeenCalledOnce();
  await handler("plugins:host-panel-call")(event, { token, operation: "close" });
});
