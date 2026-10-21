import { afterEach, expect, test, vi } from "vitest";
import type { RunEvent } from "@modera/contracts";
import {
  DesktopActivityState,
  desktopDocument,
  validateDesktopWindow,
} from "../apps/desktop/src/main/desktop-windows/policy";
import { desktopWindowsExtension } from "../apps/desktop/src/main/plugins/desktop-windows-extension";
import type { PluginRuntimeEntry } from "@modera/plugin-host";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {},
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    });
    destroyed = false;
    bounds = { x: 100, y: 100, width: 200, height: 200 };
    constructor(public options: unknown) {
      super();
    }
    setIgnoreMouseEvents = vi.fn();
    loadURL = vi.fn(async () => {});
    showInactive = vi.fn();
    getBounds() {
      return this.bounds;
    }
    setPosition(x: number, y: number) {
      this.bounds.x = x;
      this.bounds.y = y;
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  }
  return {
    BrowserWindow: Window,
    ipcMain: new EventEmitter(),
    screen: {
      getPrimaryDisplay: () => ({
        workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      }),
      getCursorScreenPoint: () => ({ x: 150, y: 160 }),
    },
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        on: vi.fn(),
        webRequest: { onBeforeRequest: vi.fn() },
      }),
    },
  };
});
import { ipcMain } from "electron";
import { DesktopWindowService } from "../apps/desktop/src/main/desktop-windows/desktop-window-service";

const services: DesktopWindowService[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
});
const options = {
  id: "pet",
  title: "Pet",
  html: "<script>void 0</script>",
  width: 200,
  height: 200,
};

test("rejects invalid dimensions and constrains document networking before plugin markup", () => {
  expect(() => validateDesktopWindow({ ...options, width: NaN })).toThrow();
  expect(() => validateDesktopWindow({ ...options, id: "../other" })).toThrow();
  const html = desktopDocument(options.html);
  expect(html.indexOf("Content-Security-Policy")).toBeLessThan(
    html.indexOf("<script>"),
  );
  expect(html).toContain("connect-src 'none'");
  expect(html).toContain("img-src data:");
});

test("aggregates concurrent runs and multiple pending inputs without leaking event contents", () => {
  const state = new DesktopActivityState();
  const send = (type: string, runId: string, extra = {}) =>
    state.accept({ type, runId, sessionId: "s", ...extra } as RunEvent);
  expect(send("run.started", "a")).toBe("running");
  send("run.started", "b");
  send("run.input.wait", "a", { waiting: true, toolCallId: "first" });
  send("run.input.wait", "a", { waiting: true, toolCallId: "second" });
  expect(
    send("run.input.wait", "a", { waiting: false, toolCallId: "first" }),
  ).toBe("waiting");
  expect(send("run.completed", "b")).toBe("waiting");
  expect(
    send("run.input.wait", "a", { waiting: false, toolCallId: "second" }),
  ).toBe("running");
  expect(send("run.failed", "a", { message: "secret" })).toBe("failed");
});

test("owner-bound windows isolate messages and close on revocation; image updates support large sprites", async () => {
  const service = new DesktopWindowService();
  services.push(service);
  const controller = new AbortController();
  const a = await service.open("a", options, controller.signal, false);
  const b = await service.open(
    "b",
    options,
    new AbortController().signal,
    true,
  );
  const entries = [
    ...(service as unknown as { entries: Set<{ window: any }> }).entries,
  ];
  const first = entries[0]!.window;
  const second = entries[1]!.window;
  const receiveA = vi.fn(),
    receiveB = vi.fn();
  a.onMessage(receiveA);
  b.onMessage(receiveB);
  ipcMain.emit(
    "desktop-window:command",
    { sender: first.webContents, senderFrame: {} },
    "message",
    "rejected",
  );
  expect(receiveA).not.toHaveBeenCalled();
  ipcMain.emit(
    "desktop-window:command",
    { sender: first.webContents, senderFrame: first.webContents.mainFrame },
    "message",
    "accepted",
  );
  expect(receiveA).toHaveBeenCalledWith("accepted");
  expect(receiveB).not.toHaveBeenCalled();
  await a.update({ sprite: "x".repeat(2 * 1024 * 1024) });
  service.onRunEvent({
    type: "run.started",
    runId: "r",
    sessionId: "s",
  } as RunEvent);
  expect(second.webContents.send).toHaveBeenCalledWith(
    "desktop-window:activity",
    "running",
  );
  expect(first.webContents.send).not.toHaveBeenCalledWith(
    "desktop-window:activity",
    "running",
  );
  controller.abort();
  expect(first.isDestroyed()).toBe(true);
  expect(second.isDestroyed()).toBe(false);
  await expect(a.update({})).rejects.toThrow();
});

test("capability checks permission and revokes retained handles when disabled", async () => {
  const instance = (permissions: string[]) =>
    ({
      source: { manifest: { id: "pet", permissions } },
      controller: new AbortController(),
    }) as unknown as PluginRuntimeEntry;
  const handle = {
    update: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    onMessage: vi.fn(() => () => {}),
  };
  const open = vi.fn(async () => handle);
  let enabled = true;
  const extension = desktopWindowsExtension(
    () => enabled,
    () => ({ open }),
  );
  expect(extension.context!(instance([]))).toEqual({});
  const entry = instance(["pal.desktop.windows"]);
  const api = extension.context!(entry).desktopWindows!;
  const window = await api.open(options);
  expect(open).toHaveBeenCalledWith(
    "pet",
    options,
    entry.controller!.signal,
    false,
  );
  enabled = false;
  await expect(window.update({})).rejects.toThrow("unavailable");
  await expect(api.open(options)).rejects.toThrow("unavailable");
  await window.close();
  expect(handle.close).toHaveBeenCalled();
});

test("replacing an owner's window retires old handles without affecting another owner", async () => {
  const service = new DesktopWindowService();
  services.push(service);
  const signal = new AbortController().signal;
  const old = await service.open("a", options, signal, false);
  const other = await service.open("b", options, signal, false);
  const replacement = await service.open("a", options, signal, false);
  await expect(old.update({})).rejects.toThrow("closed");
  await expect(other.update({})).resolves.toBeUndefined();
  await old.close();
  await expect(replacement.update({})).resolves.toBeUndefined();
  service.closeAll();
  await expect(replacement.update({})).rejects.toThrow("closed");
  await expect(other.update({})).rejects.toThrow("closed");
});
