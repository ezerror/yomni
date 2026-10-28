import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) },
}));
import { ipcMain } from "electron";
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";
import { unwrapHostPanelReply } from "../src/shared/host-panel-transport";

it("opens conversations through a live host workbench lease and preserves project scope", async () => {
  let allowed = false;
  const conversation = {
    id: "12345678-1234-4234-8234-123456789abc",
    projectId: "p",
    deletedAt: undefined as string | undefined,
  };
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.board",
          owner: "example",
          slot: "pal.ui.workbench",
          hostRenderer: "fixture",
        },
      ],
      canSchedule: () => allowed,
      hostRenderer: async () => "",
      configurationDirectory: async () => undefined,
      uiRequest: async () => ({ title: "Tasks", children: [] }),
      onUiChanged() {},
    } as never,
    { get: () => ({ id: "p" }) } as never,
    { get: async () => conversation } as never,
    {} as never,
    {} as never,
  );
  const handler = (name: string) =>
    vi.mocked(ipcMain.handle).mock.calls.findLast(([id]) => id === name)![1];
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
  conversation.projectId = "other";
  await expect(
    call("conversation-open", { sessionId: conversation.id }),
  ).rejects.toThrow("outside");
  allowed = true;
  await call("conversation-open", { sessionId: conversation.id });
  await call("close");
  await expect(
    call("conversation-open", { sessionId: conversation.id }),
  ).rejects.toThrow("closed");
});

it("settles late unmount cleanup after close while keeping closed commands and foreign leases rejected", async () => {
  const release = vi.fn();
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.panel",
          owner: "example",
          slot: "pal.ui.panel",
          hostRenderer: "fixture",
          sandboxDocuments: true,
        },
      ],
      hostRenderer: async () => "",
      configurationDirectory: async () => undefined,
      uiRequest: async () => ({ title: "Panel", children: [] }),
      onUiChanged() {},
    } as never,
    { get: () => ({ id: "p" }) } as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    { release } as never,
  );
  const handler = (name: string) =>
    vi.mocked(ipcMain.handle).mock.calls.findLast(([id]) => id === name)![1];
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = { sender, senderFrame: sender.mainFrame } as never;
  const call: ReturnType<typeof handler> = async (...args) =>
    unwrapHostPanelReply(await handler("plugins:host-panel-call")(...args));
  for (let index = 0; index < 6; index++) {
    const { token } = await handler("plugins:host-panel-open")(event, {
      id: "example.panel",
      projectId: "p",
      sessionId: "",
      locale: "en",
    });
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
    await expect(
      call(event, {
        token,
        operation: "pal.command.execute",
        input: { id: "pal.host.interaction.list", input: {} },
      }),
    ).resolves.toEqual([]);
    await expect(
      call(event, {
        token,
        operation: "pal.command.execute",
        input: { id: "pal.dialog.confirm", input: {} },
      }),
    ).rejects.toThrow("Host panel closed");
    for (const operation of ["suspend", "document-release", "close"])
      await expect(
        call(event, { token, operation, input: "url" }),
      ).resolves.toBeUndefined();
    for (const operation of ["resume", "snapshot"])
      await expect(call(event, { token, operation })).rejects.toThrow(
        "Host panel closed",
      );
  }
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
          slot: "pal.ui.panel",
          hostRenderer: "fixture",
          commands: ["example.read"],
        },
      ],
      hostRenderer: async () => "",
      configurationDirectory: async () => undefined,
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
    registerPluginUiIpc(
      plugins as never,
      { get: () => ({ id: "p" }) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const handler = (name: string) =>
      vi.mocked(ipcMain.handle).mock.calls.findLast(([id]) => id === name)![1];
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
    for (const id of ["example.read", "pal.host.interaction.list"]) {
      const { token } = await open();
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const pending = call(event, {
        token,
        operation: "pal.command.execute",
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
      operation: "pal.command.execute",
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
