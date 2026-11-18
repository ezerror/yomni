import { afterEach, expect, it, vi } from "vitest";
import { unwrapHostResult } from "@yomni/contracts";
import { EventEmitter } from "node:events";
const electron = vi.hoisted(() => ({
  listeners: new Map<string, (...args: any[]) => any>(),
  views: [] as any[],
  handlers: new Map<string, (...args: any[]) => any>(),
  protocols: new Map<string, (request: Request) => Promise<Response>>(),
  clipboard: {
    readText: vi.fn(async () => "clipboard"),
    writeText: vi.fn(async (_text: string) => {}),
  },
}));
vi.mock("electron", () => ({
  app: {
    getVersion: () => "1.0.0",
    getLocale: () => "en",
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  clipboard: electron.clipboard,
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  nativeTheme: {
    on: vi.fn(),
    removeListener: vi.fn(),
    shouldUseDarkColors: true,
  },
  WebContentsView: class {
    webContents = Object.assign(new EventEmitter(), {
      id: 1000 + electron.views.length,
      mainFrame: {},
      send: vi.fn(),
      loadURL: vi.fn(async () => {}),
      close: vi.fn(),
      focus: vi.fn(),
      isDestroyed: () => false,
    });
    setBackgroundColor = vi.fn();
    setVisible = vi.fn();
    setBounds = vi.fn();
    constructor() {
      electron.views.push(this);
    }
  },
  ipcMain: {
    on: (name: string, callback: (...args: any[]) => any) =>
      electron.listeners.set(name, callback),
    removeListener: (name: string) => electron.listeners.delete(name),
    handle: (name: string, callback: (...args: any[]) => any) =>
      electron.handlers.set(name, callback),
    removeHandler: (name: string) => electron.handlers.delete(name),
  },
  protocol: {
    handle: (name: string, callback: (request: Request) => Promise<Response>) =>
      electron.protocols.set(name, callback),
    unhandle: (name: string) => electron.protocols.delete(name),
  },
}));
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import {
  createFrontendServiceHandle,
  createFrontendServiceTransport,
} from "../../../packages/plugin-sdk/src/frontend-services";
import { PLATFORM_MAIN_WINDOW_SLOT } from "@yomni/contracts/platform-window";
import {
  electronPlatformSource,
  ELECTRON_PLATFORM_OWNER,
} from "../src/main/platform/electron-platform-source";
import { PluginWindowHost } from "../src/main/platform/plugin-window-host";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const dispose of cleanups.splice(0).reverse()) await dispose();
  electron.handlers.clear();
  electron.listeners.clear();
  electron.views.length = 0;
  electron.protocols.clear();
});

it.each([false, true])(
  "reveals and restores a window with maximized=%s using the appropriate native action",
  async (maximized) => {
    const signal = new AbortController().signal;
    const host = new PluginWindowHost({
      select: () => ({
        owner: "example.ui",
        frontend: "main",
        entry: "index.html",
        signal,
        read: async () => ({ body: new Uint8Array(), mime: "text/html" }),
      }),
      handle: async () => {
        throw new Error("No service needed");
      },
      changed: () => () => {},
    });
    cleanups.push(() => host.dispose());
    const sender = Object.assign(new EventEmitter(), {
      id: 42,
      mainFrame: {},
      send: vi.fn(),
      isDestroyed: () => false,
    });
    const window = Object.assign(new EventEmitter(), {
      webContents: sender,
      isDestroyed: () => false,
      isMaximized: () => maximized,
      isMinimized: vi.fn(() => false),
      isFullScreen: () => false,
      isFocused: () => false,
      isVisible: () => false,
      restore: vi.fn(),
      unmaximize: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      loadURL: vi.fn(async () => {}),
    });
    host.attach(window as never, PLATFORM_MAIN_WINDOW_SLOT);
    const invoke = electron.handlers.get("yomni.application.window")!;
    const event = { sender, senderFrame: sender.mainFrame };
    await invoke(event, { operation: "show" });
    expect(window.restore).not.toHaveBeenCalled();
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);

    window.isMinimized.mockReturnValue(true);
    await invoke(event, { operation: "show" });
    expect(window.restore).toHaveBeenCalledTimes(1);
    expect(window.show).toHaveBeenCalledTimes(2);
    expect(window.focus).toHaveBeenCalledTimes(2);
    expect(window.restore.mock.invocationCallOrder[0]).toBeLessThan(
      window.show.mock.invocationCallOrder[1]!,
    );

    await invoke(event, { operation: "restore" });
    expect(window.restore).toHaveBeenCalledTimes(2);
    expect(window.unmaximize).not.toHaveBeenCalled();

    window.isMinimized.mockReturnValue(false);
    await invoke(event, { operation: "restore" });
    expect(window.restore).toHaveBeenCalledTimes(maximized ? 2 : 3);
    expect(window.unmaximize).toHaveBeenCalledTimes(maximized ? 1 : 0);
  },
);

it("loads a declared root frontend, uses its ordinary data services and releases them with its window", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  cleanups.push(() => runtime.close());
  runtime.add(
    electronPlatformSource({
      shell: { openPath: async () => "" },
      openers: { list: async () => [], open: async () => false },
    }),
  );
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.data",
      name: "Data",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [],
      declarations: {},
      provides: {
        "example.data.query": { contract: "example.query", apiVersion: 1 },
      },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "example.data.query": {
            contract: "example.query",
            apiVersion: 1,
            methods: {
              conflict: {
                call: async () => {
                  throw Object.assign(new Error("Changed elsewhere"), {
                    code: "CONFLICT",
                    source: "example.data",
                    retryable: true,
                  });
                },
              },
              echo: {
                call: async (input, context) => ({
                  input,
                  caller: context.caller,
                  sessionId: context.sessionId,
                }),
              },
            },
            events: {
              changed: { subscribe: () => () => {} },
            },
          },
        },
      }),
    }),
  });
  const contribution = {
    id: "example.ui.root",
    target: { slot: PLATFORM_MAIN_WINDOW_SLOT, version: 1 },
    content: { frontend: "main" },
  };
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.ui",
      name: "UI",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [],
      contributions: ["slotContributions"],
      declarations: { consumes: { slots: [contribution] } },
      frontends: { main: { root: "ui", entry: "index.html" } },
      consumes: {
        data: { contract: "example.query", apiVersion: 1, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async () => ({ slotContributions: [contribution] }),
    }),
  });
  await runtime.reconcile(
    new Set([ELECTRON_PLATFORM_OWNER, "example.data", "example.ui"]),
  );
  expect(
    runtime.list().map(({ state }) => state),
    JSON.stringify(
      runtime.list().map(({ state, error }) => ({ state, error })),
    ),
  ).toEqual(["active", "active", "active"]);
  const read = vi.fn(async (path: string) => ({
    body: new TextEncoder().encode(
      path === "index.html"
        ? '<script type="module" src="assets/app.js"></script>'
        : "export const loaded = true;",
    ),
    mime: path.endsWith("html") ? "text/html" : "text/javascript",
  }));
  const host = new PluginWindowHost({
    select: (slot) => {
      const item = runtime.slots.resolve(ELECTRON_PLATFORM_OWNER, slot, {}, "")
        .matches[0];
      return item
        ? {
            owner: item.owner,
            frontend: "main",
            entry: "index.html",
            signal: runtime.lifetime(item.owner).signal,
            read,
          }
        : undefined;
    },
    frontend: (owner, frontend) => ({
      owner,
      frontend,
      entry: "index.html",
      signal: runtime.lifetime(owner).signal,
      read,
    }),
    preload: "application.cjs",
    handle: async (owner, alias) => runtime.serviceHandle(owner, alias),
    changed: () => () => {},
  });
  cleanups.push(() => host.dispose());
  const sender = Object.assign(new EventEmitter(), {
    id: 42,
    mainFrame: {},
    send: vi.fn(),
    getZoomFactor: () => 1.25,
    isDestroyed: () => false,
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: sender,
    contentView: {
      children: [] as any[],
      addChildView(view: any) {
        this.children.push(view);
      },
      removeChildView(view: any) {
        this.children = this.children.filter((item) => item !== view);
      },
    },
    isDestroyed: () => false,
    isMaximized: () => false,
    isFullScreen: () => false,
    isFocused: () => true,
    isVisible: () => true,
    hide: vi.fn(),
    close: vi.fn(),
    loadURL: vi.fn(async (_url: string) => {}),
  });
  const initialInput = {
    arguments: ["yomni.exe", "--example-view=first"],
    cwd: "C:/work",
  };
  host.setInput(window as never, initialInput);
  host.attach(window as never, PLATFORM_MAIN_WINDOW_SLOT);
  const url = window.loadURL.mock.calls[0]![0];
  const html = await electron.protocols.get("yomni-application")!(
    new Request(url),
  );
  expect(await html.text()).toContain("assets/app.js");
  const asset = await electron.protocols.get("yomni-application")!(
    new Request(new URL("assets/app.js", url)),
  );
  expect(await asset.text()).toContain("loaded = true");
  const event = { sender, senderFrame: sender.mainFrame };
  const clipboard = electron.handlers.get("yomni.application.clipboard")!;
  expect(await clipboard(event, { operation: "readText" })).toBe("clipboard");
  let finishWrite!: () => void;
  const write = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  electron.clipboard.writeText.mockReturnValueOnce(write);
  const copied = clipboard(event, {
    operation: "writeText",
    text: "exact text",
  });
  let clipboardSettled = false;
  void Promise.resolve(copied).then(() => {
    clipboardSettled = true;
  });
  await Promise.resolve();
  expect(clipboardSettled).toBe(false);
  finishWrite();
  await expect(copied).resolves.toBeUndefined();
  expect(
    await electron.handlers.get("yomni.application.input")!(event),
  ).toEqual(initialInput);
  const nextInput = {
    arguments: ["yomni.exe", "--example-view=second"],
    cwd: "D:/work",
  };
  host.setInput(window as never, nextInput);
  expect(
    await electron.handlers.get("yomni.application.input")!(event),
  ).toEqual(nextInput);
  expect(sender.send).toHaveBeenCalledWith(
    "yomni.application.input.changed",
    nextInput,
  );
  const transport = createFrontendServiceTransport((operation, input) =>
    electron.handlers.get(`yomni.application.service.${operation}`)!(
      event,
      input,
    ).then(unwrapHostResult),
  );
  const data = createFrontendServiceHandle(transport, "data");
  expect(await data.call("echo", { value: 1 }, { sessionId: "first" })).toEqual(
    { input: { value: 1 }, caller: "example.ui", sessionId: "first" },
  );
  expect(
    await electron.handlers.get("yomni.application.window")!(event, {
      operation: "state",
    }),
  ).toMatchObject({ focused: true });
  await expect(data.call("conflict", {})).rejects.toMatchObject({
    name: "RemoteHostError",
    code: "CONFLICT",
    source: "example.data",
    retryable: true,
  });
  const overlays = electron.handlers.get("yomni.application.overlay")!;
  const { id } = await overlays(event, {
    operation: "open",
    input: { owner: "example.ui", frontend: "layer", input: { locale: "en" } },
  });
  const view = electron.views[0]!;
  const layerEvent = {
    sender: view.webContents,
    senderFrame: view.webContents.mainFrame,
  };
  expect(
    await electron.handlers.get("yomni.application.input")!(layerEvent),
  ).toEqual({ locale: "en" });
  await overlays(event, {
    operation: "layout",
    id,
    input: { x: 10, y: 20, width: 200, height: 100, visible: true },
  });
  expect(view.setBounds).toHaveBeenCalledWith({
    x: 13,
    y: 25,
    width: 250,
    height: 125,
  });
  await overlays(event, { operation: "input", id, input: { locale: "zh" } });
  expect(view.webContents.send).toHaveBeenCalledWith(
    "yomni.application.input.changed",
    { locale: "zh" },
  );
  // Native guests sit outside the root DOM. The page decides how to dismiss its layers.
  const guest = { id: 77, hostWebContents: sender };
  electron.listeners.get("yomni.platform.pointer")!({ sender: guest });
  expect(sender.send).toHaveBeenCalledWith(
    "yomni.application.overlay.outside",
    {
      id,
    },
  );
  expect(view.webContents.close).not.toHaveBeenCalled();
  await electron.handlers.get("yomni.application.close-listen")!(event, {
    active: true,
  });
  const requestedClose = { preventDefault: vi.fn() };
  window.emit("close", requestedClose);
  expect(requestedClose.preventDefault).toHaveBeenCalledOnce();
  expect(sender.send).toHaveBeenCalledWith("yomni.application.close-requested");
  const closeChoice = electron.handlers.get("yomni.application.close-choice")!;
  await closeChoice(event, { choice: "hide" });
  expect(window.hide).toHaveBeenCalledOnce();
  await closeChoice(event, { choice: "cancel" });
  expect(window.close).not.toHaveBeenCalled();
  await closeChoice(event, { choice: "close" });
  expect(window.close).toHaveBeenCalledOnce();
  const approvedClose = { preventDefault: vi.fn() };
  window.emit("close", approvedClose);
  expect(approvedClose.preventDefault).not.toHaveBeenCalled();
  host.beginQuit();
  const quittingClose = { preventDefault: vi.fn() };
  window.emit("close", quittingClose);
  expect(quittingClose.preventDefault).not.toHaveBeenCalled();
  const channel = unwrapHostResult(
    await electron.handlers.get("yomni.application.service.open")!(event, {
      alias: "data",
      method: "changed",
      kind: "subscription",
    }),
  ) as { id: string };
  const cancelled = expect(
    electron.handlers.get("yomni.application.service.next")!(event, channel),
  ).resolves.toMatchObject({
    ok: false,
    error: {
      code: "CANCELLED",
      source: "plugin-service",
      retryable: false,
    },
  });
  window.emit("closed");
  await cancelled;
  const released = host.signal(sender as never);
  expect(released.aborted).toBe(true);
  expect(() => released.throwIfAborted()).toThrow(
    expect.objectContaining({ code: "CANCELLED" }),
  );
  expect(() => host.signal({ id: -1 } as never)).toThrow(
    "Application frontend unavailable",
  );
  for (let attempt = 0; attempt < 2; ++attempt)
    expect(
      await electron.handlers.get("yomni.application.service.close")!(
        event,
        channel,
      ),
    ).toEqual({ ok: true, value: undefined });
  expect(view.webContents.close).toHaveBeenCalledTimes(1);
  expect(window.contentView.children).toEqual([]);
  expect(
    (await electron.protocols.get("yomni-application")!(new Request(url)))
      .status,
  ).toBe(404);
  await expect(data.call("echo", {})).rejects.toMatchObject({
    code: "CANCELLED",
    source: "plugin-service",
  });
});

it("releases a destroyed native window without reading its dead Electron properties", () => {
  const owner = new AbortController();
  const host = new PluginWindowHost({
    select: () => ({
      owner: "example.ui",
      frontend: "main",
      entry: "index.html",
      signal: owner.signal,
      read: async () => ({ body: new Uint8Array(), mime: "text/html" }),
    }),
    handle: async () => {
      throw new Error("No service needed");
    },
    changed: () => () => {},
  });
  cleanups.push(() => host.dispose());
  let destroyed = false;
  const sender = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
  });
  Object.defineProperty(sender, "id", {
    get: () => {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return 73;
    },
  });
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
    loadURL: vi.fn(async () => {}),
  });
  Object.defineProperty(window, "webContents", {
    get: () => {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return sender;
    },
  });
  host.attach(window as never, PLATFORM_MAIN_WINDOW_SLOT);
  const signal = host.signal(sender as never);
  destroyed = true;
  expect(() => window.emit("closed")).not.toThrow();
  expect(signal.aborted).toBe(true);
  expect(host.signal(sender as never)).toBe(signal);
  expect(() => owner.abort()).not.toThrow();
  expect(() => host.dispose()).not.toThrow();
});
