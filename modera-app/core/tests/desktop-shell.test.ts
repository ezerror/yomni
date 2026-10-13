import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import type { ConversationSummary } from "@modera/contracts";
const mocks = vi.hoisted(() => ({
  quit: vi.fn(),
  handlers: new Map<string, (...args: any[]) => any>(),
  save: vi.fn(),
  load: vi.fn(async () => ({})),
  menu: vi.fn(),
  trayImage: vi.fn(),
  trayDestroy: vi.fn(),
}));
vi.mock("electron", () => ({
  app: Object.assign(new EventEmitter(), {
    quit: mocks.quit,
    isPackaged: false,
  }),
  BrowserWindow: {
    fromWebContents: (sender: { owner: unknown }) => sender.owner,
  },
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => any) =>
      mocks.handlers.set(name, handler),
  },
  Menu: { buildFromTemplate: mocks.menu },
  nativeTheme: new EventEmitter(),
  Tray: class extends EventEmitter {
    setImage = mocks.trayImage;
    setToolTip() {}
    setContextMenu() {}
    popUpContextMenu() {}
    destroy = mocks.trayDestroy;
  },
}));
vi.mock("../apps/desktop/src/main/window/app-icon", () => ({
  appIcon: () => ({ resize: () => ({}) }),
}));
vi.mock("../apps/desktop/src/main/infrastructure/atomic-json", () => ({
  readJson: mocks.load,
  writeJson: mocks.save,
}));
import { app, nativeTheme } from "electron";
import { DesktopShell } from "../apps/desktop/src/main/window/desktop-shell";
import { taskMenuGroups } from "../apps/desktop/src/main/window/task-menu";
afterEach(() => {
  app.emit("will-quit");
  app.removeAllListeners();
  vi.clearAllMocks();
});
function windowFixture() {
  return Object.assign(new EventEmitter(), {
    hide: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    restore: vi.fn(),
    isMinimized: () => false,
    isDestroyed: () => false,
    setIcon: vi.fn(),
    webContents: Object.assign(new EventEmitter(), {
      send: vi.fn(),
      isLoadingMainFrame: () => false,
    }),
  });
}
async function fixture() {
  const window = windowFixture();
  const shell = new DesktopShell({
    dataPath: "test",
    window: () => window as never,
    tasks: async () => [],
  });
  await shell.initialize();
  shell.attach(window as never);
  Object.assign(window.webContents, { owner: window });
  return { window, shell };
}
test("refreshes tray and live window icons on native theme changes and cleans up", async () => {
  const { window, shell } = await fixture();
  const second = windowFixture();
  shell.attach(second as never);
  nativeTheme.emit("updated");
  expect(mocks.trayImage).toHaveBeenCalledTimes(1);
  expect(window.setIcon).toHaveBeenCalledTimes(2);
  expect(second.setIcon).toHaveBeenCalledTimes(2);
  second.emit("closed");
  nativeTheme.emit("updated");
  expect(second.setIcon).toHaveBeenCalledTimes(2);
  app.emit("will-quit");
  expect(nativeTheme.listenerCount("updated")).toBe(0);
  expect(mocks.trayDestroy).toHaveBeenCalledTimes(1);
});
test("groups exclude removed, archived and hidden tasks and sort recent first", () => {
  const item = (id: string, rest = {}) =>
    ({
      id,
      title: id,
      projectId: "p",
      updatedAt: id,
      ...rest,
    }) as ConversationSummary;
  const groups = taskMenuGroups([
    item("1", { pinned: true }),
    item("2", { run: { status: "running" } }),
    item("3", { archived: true }),
    item("4", { hidden: true }),
    item("5", { deletedAt: "now" }),
  ]);
  expect(groups.map((group) => group.items.map((item) => item.id))).toEqual([
    ["2"],
    ["1"],
    ["2", "1"],
  ]);
});
test("renderer confirmation cancels, hides to tray and remembers only explicit choices", async () => {
  const { window } = await fixture();
  const event = { sender: window.webContents };
  const choice = mocks.handlers.get("desktop-shell:close-choice")!;
  const state = mocks.handlers.get("desktop-shell:close-state")!;
  window.emit("close", { preventDefault: vi.fn() });
  expect(state(event)).toEqual({ open: true, tray: true });
  expect(window.webContents.send).toHaveBeenCalledWith(
    "desktop-shell:close-request",
  );
  await choice(event, "cancel", true);
  expect(window.hide).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
  window.emit("close", { preventDefault: vi.fn() });
  await choice(event, "tray", true);
  expect(window.hide).toHaveBeenCalledOnce();
  expect(mocks.save).toHaveBeenCalledWith(
    expect.stringContaining("desktop-shell.json"),
    { close: "tray" },
  );
  window.emit("close", { preventDefault: vi.fn() });
  await vi.waitFor(() => expect(window.hide).toHaveBeenCalledTimes(2));
});
test("rejects unsolicited choices and quits without prompting again", async () => {
  const { window } = await fixture();
  const choice = mocks.handlers.get("desktop-shell:close-choice")!;
  await expect(
    choice({ sender: window.webContents }, "exit", false),
  ).rejects.toThrow();
  window.emit("close", { preventDefault: vi.fn() });
  await expect(
    choice({ sender: window.webContents }, "invalid", false),
  ).rejects.toThrow();
  await choice({ sender: window.webContents }, "exit", false);
  expect(mocks.quit).toHaveBeenCalledOnce();
  app.emit("before-quit");
  const preventDefault = vi.fn();
  window.emit("close", { preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
});
test("new chat command restores and routes to the renderer", async () => {
  const { window, shell } = await fixture();
  await shell.command(["--modera-new-chat"]);
  expect(window.show).toHaveBeenCalledOnce();
  expect(window.webContents.send).toHaveBeenCalledWith(
    "desktop-shell:new-chat",
    undefined,
  );
});
test("task shortcut routes a valid task and ignores a stale task", async () => {
  const window = windowFixture();
  const shell = new DesktopShell({
    dataPath: "test",
    window: () => window as never,
    tasks: async () => [
      {
        id: "task-1",
        projectId: "p",
        title: "Task",
        updatedAt: "now",
      } as ConversationSummary,
    ],
  });
  await shell.initialize();
  await shell.command(["--modera-task=task-1"]);
  expect(window.webContents.send).toHaveBeenCalledWith(
    "desktop-shell:navigate",
    { projectId: "p", target: { type: "conversation", sessionId: "task-1" } },
  );
  window.webContents.send.mockClear();
  await shell.command(["--modera-task=removed"]);
  expect(window.webContents.send).not.toHaveBeenCalled();
});
