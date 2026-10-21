import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { BrowserWindow, WebContents } from "electron";
import { AccountWindows } from "../apps/desktop/src/main/window/account-windows";

function fixture() {
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    webContents: Object.assign(new EventEmitter(), {
      send: vi.fn(),
      isLoadingMainFrame: vi.fn(() => false),
    }),
    show: vi.fn(),
    hide: vi.fn(),
    focus: vi.fn(),
    restore: vi.fn(),
    close: vi.fn(),
    destroy: vi.fn(),
  });
  return { window, native: window as unknown as BrowserWindow };
}
const signedOut = { setupRequired: false, user: null };
const signedIn = {
  setupRequired: false,
  user: {
    id: "user",
    username: "user",
    displayName: "User",
    role: "admin" as const,
    disabled: false,
    createdAt: new Date().toISOString(),
  },
};

it("allows login during preparation but opens no workspace before services are ready", () => {
  const login = fixture(),
    workspace = fixture();
  const createWorkspace = vi.fn(() => workspace.native);
  const windows = new AccountWindows({
    signedIn: false,
    workspaceReady: false,
    workspaces: new Set(),
    createWorkspace,
    createLogin: () => login.native,
  });
  windows.show();
  windows.notify(signedIn);
  login.window.emit("ready-to-show");
  expect(login.window.show).toHaveBeenCalled();
  expect(createWorkspace).not.toHaveBeenCalled();
  windows.ready();
  expect(createWorkspace).toHaveBeenCalledOnce();
});

it("keeps the login sender until the workspace is ready and restores the existing workspace", async () => {
  const login = fixture();
  const workspace = fixture();
  const workspaces = new Set<BrowserWindow>();
  const createWorkspace = vi.fn(() => {
    workspaces.add(workspace.native);
    return workspace.native;
  });
  const windows = new AccountWindows({
    signedIn: false,
    workspaces,
    createWorkspace,
    createLogin: () => login.native,
  });
  expect(windows.show()).toBe(login.native);
  login.window.emit("ready-to-show");
  expect(login.window.show).toHaveBeenCalledOnce();
  windows.notify(signedIn);
  expect(createWorkspace).toHaveBeenCalledOnce();
  expect(login.window.destroy).not.toHaveBeenCalled();
  workspace.window.emit("ready-to-show");
  expect(workspace.window.show).toHaveBeenCalledOnce();
  await new Promise(setImmediate);
  expect(login.window.destroy).toHaveBeenCalledOnce();
  windows.notify(signedOut);
  expect(workspace.window.hide).toHaveBeenCalledOnce();
  windows.notify(signedIn);
  expect(createWorkspace).toHaveBeenCalledOnce();
});

it("only closes the owned login window and ignores account profile changes", () => {
  const login = fixture();
  const windows = new AccountWindows({
    signedIn: false,
    workspaces: new Set(),
    createWorkspace: vi.fn(),
    createLogin: () => login.native,
  });
  windows.show();
  expect(() => windows.closeLogin({} as WebContents)).toThrow("不可用");
  windows.closeLogin(login.native.webContents);
  expect(login.window.close).toHaveBeenCalledOnce();
  login.window.emit("ready-to-show");
  windows.notify(signedOut);
  expect(login.window.show).toHaveBeenCalledOnce();
});

it("does not destroy a login window reopened during a pending transition", async () => {
  const login = fixture();
  const workspace = fixture();
  const windows = new AccountWindows({
    signedIn: false,
    workspaces: new Set([workspace.native]),
    createWorkspace: vi.fn(),
    createLogin: () => login.native,
  });
  windows.show();
  login.window.emit("ready-to-show");
  windows.notify(signedIn);
  windows.notify(signedOut);
  await new Promise(setImmediate);
  expect(login.window.destroy).not.toHaveBeenCalled();
  expect(login.window.show).toHaveBeenCalledTimes(2);
});

it("defers tray destinations to the authenticated workspace instead of sending them to the login renderer", () => {
  const login = fixture();
  const workspace = fixture();
  const windows = new AccountWindows({
    signedIn: false,
    workspaces: new Set([workspace.native]),
    createWorkspace: vi.fn(),
    createLogin: () => login.native,
  });
  windows.route("desktop-shell:navigate", { sessionId: "old" });
  windows.route("desktop-shell:new-chat");
  expect(workspace.window.webContents.send).not.toHaveBeenCalled();
  expect(login.window.webContents.send).not.toHaveBeenCalled();
  windows.notify(signedIn);
  expect(workspace.window.webContents.send).toHaveBeenCalledOnce();
  expect(workspace.window.webContents.send).toHaveBeenCalledWith(
    "desktop-shell:new-chat",
    undefined,
  );
});
