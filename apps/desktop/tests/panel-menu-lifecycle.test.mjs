import { afterEach, expect, test, vi } from "vitest";
import { BrowserWindow, ipcMain } from "electron";
import { registerPanelMenu } from "../src/main/plugin-surfaces/panel-menu";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class Window extends EventEmitter {
    static instances = [];
    static fromWebContents(contents) {
      return contents.owner;
    }
    destroyed = false;
    contents = Object.assign(new EventEmitter(), {
      owner: this,
      mainFrame: {},
      setWindowOpenHandler() {},
      send() {},
      getZoomFactor: () => 1,
      setZoomFactor() {},
    });
    constructor() {
      super();
      Window.instances.push(this);
    }
    get webContents() {
      if (this.destroyed) throw new TypeError("Object has been destroyed");
      return this.contents;
    }
    getContentBounds() {
      return { x: 0, y: 0, width: 800, height: 600 };
    }
    getBounds() {
      return this.getContentBounds();
    }
    isDestroyed() {
      return this.destroyed;
    }
    loadFile() {
      return Promise.resolve();
    }
    hide() {}
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  }
  const handlers = new Map();
  return {
    app: Object.assign(new EventEmitter(), { quit: vi.fn() }),
    BrowserWindow: Window,
    ipcMain: {
      handlers,
      handle: (name, handler) => handlers.set(name, handler),
    },
    screen: {
      getDisplayNearestPoint: () => ({
        workArea: { x: 0, y: 0, width: 1600, height: 1000 },
      }),
      getDisplayMatching: () => ({
        workArea: { x: 0, y: 0, width: 1600, height: 1000 },
        scaleFactor: 1,
      }),
    },
  };
});

afterEach(() => {
  BrowserWindow.instances.length = 0;
  ipcMain.handlers.clear();
  vi.unstubAllGlobals();
});

test("closing a destroyed parent cleans up its menu and resolves pending selection", async () => {
  vi.stubGlobal("__dirname", "/main");
  registerPanelMenu({
    preload: () => "/preload/application.cjs",
    load: async () => {},
  });
  const parent = new BrowserWindow();
  const contents = parent.webContents;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  await ipcMain.handlers.get("panel-menu:prepare")(event, "menu");
  const popup = BrowserWindow.instances[1];
  const selection = ipcMain.handlers.get("panel-menu:show")(event, {
    x: 0,
    y: 0,
    items: [{ id: "open", label: "Open" }],
  });
  expect(() => parent.destroy()).not.toThrow();
  await expect(selection).resolves.toBeNull();
  expect(popup.isDestroyed()).toBe(true);
  expect(contents.listenerCount("did-start-loading")).toBe(0);
  expect(parent.listenerCount("move")).toBe(0);
  expect(() => popup.contents.emit("render-process-gone")).not.toThrow();
});

test("a crashed menu removes its parent close handler before being recreated", async () => {
  vi.stubGlobal("__dirname", "/main");
  registerPanelMenu({
    preload: () => "/preload/application.cjs",
    load: async () => {},
  });
  const parent = new BrowserWindow();
  const event = {
    sender: parent.webContents,
    senderFrame: parent.webContents.mainFrame,
  };
  await ipcMain.handlers.get("panel-menu:prepare")(event, "menu");
  BrowserWindow.instances[1].contents.emit("render-process-gone");
  expect(parent.listenerCount("closed")).toBe(0);
  await ipcMain.handlers.get("panel-menu:prepare")(event, "menu");
  expect(parent.listenerCount("closed")).toBe(1);
  expect(() => parent.destroy()).not.toThrow();
});
