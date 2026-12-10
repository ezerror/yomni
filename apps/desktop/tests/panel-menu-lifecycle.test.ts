import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  windows: [] as any[],
  app: undefined as unknown as EventEmitter & {
    quit: ReturnType<typeof vi.fn>;
  },
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  state.app = Object.assign(new EventEmitter(), { quit: vi.fn() });
  class Window extends EventEmitter {
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {},
      send: vi.fn(),
      setWindowOpenHandler() {},
      setZoomFactor() {},
      getZoomFactor() {
        return 1;
      },
    });
    constructor(readonly options: unknown) {
      super();
      state.windows.push(this);
    }
    static fromWebContents(contents: unknown) {
      return state.windows.find((window) => window.webContents === contents);
    }
    isDestroyed() {
      return this.destroyed;
    }
    hide() {}
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("closed");
    }
    getContentBounds() {
      return { x: 0, y: 0, width: 1000, height: 800 };
    }
    getZoomFactor() {
      return 1;
    }
  }
  return {
    app: state.app,
    BrowserWindow: Window,
    ipcMain: {
      handle: (name: string, handler: (...args: any[]) => any) =>
        state.handlers.set(name, handler),
    },
    screen: {
      getDisplayNearestPoint: () => ({
        workArea: { x: 0, y: 0, width: 1000, height: 800 },
      }),
    },
  };
});

import { BrowserWindow } from "electron";
import { registerPanelMenu } from "../src/main/plugin-surfaces/panel-menu";

it("accepts large ordinary menus, companion actions, theme values and image data", async () => {
  const parent = new BrowserWindow();
  const load = vi.fn(async () => {});
  registerPanelMenu({ preload: () => "application.cjs", load });
  const event = {
    sender: parent.webContents,
    senderFrame: parent.webContents.mainFrame,
  };
  await state.handlers.get("panel-menu:prepare")!(event, "declared-menu", "on-demand");
  expect(load).not.toHaveBeenCalled();
  expect(state.windows.at(-1)).toBe(parent);
  const label = "menu".repeat(600);
  const image = "data:image/png;base64," + "A".repeat(210000);
  const items = Array.from({ length: 10001 }, (_, i) => ({
    id: String(i),
    label,
  }));
  Object.assign(items[1]!, { icon: "history" });
  Object.assign(items[0]!, {
    image,
    children: Array.from({ length: 40 }, (_, i) => ({
      id: `child-${i}`,
      label,
    })),
    controls: {
      value: label,
      buttons: Array.from({ length: 6 }, (_, i) => ({
        id: `button-${i}`,
        label,
      })),
    },
  });
  const selection = state.handlers.get("panel-menu:show")!(event, {
    x: 0,
    y: 0,
    width: 900,
    maxHeight: 2000,
    tokens: Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => [`--yomni-${i}`, label]),
    ),
    items,
  });
  const popup = state.windows.at(-1);
  expect(load).toHaveBeenCalledWith(parent, popup, "declared-menu");
  const popupEvent = {
    sender: popup.webContents,
    senderFrame: popup.webContents.mainFrame,
  };
  const snapshot = state.handlers.get("panel-menu:state")!(popupEvent);
  expect(snapshot.request.items).toHaveLength(10001);
  expect(snapshot.request.items[0]).toMatchObject({ image, label });
  expect(snapshot.request.items[0].children).toHaveLength(40);
  expect(snapshot.request.items[1].icon).toBe("history");
  state.handlers.get("panel-menu:choose")!(popupEvent, snapshot.id, "child-39");
  await expect(selection).resolves.toBe("child-39");
  parent.destroy();
});

it.each([false, true])(
  "releases menus without cancelling or restarting application quit (open=%s)",
  async (open) => {
    state.app.quit.mockClear();
    const parent = new BrowserWindow();
    registerPanelMenu({
      preload: () => "application.cjs",
      load: async () => {},
    });
    const event = {
      sender: parent.webContents,
      senderFrame: parent.webContents.mainFrame,
    };
    await state.handlers.get("panel-menu:prepare")!(event, "declared-menu");
    const prepared = state.windows.at(-1);
    expect(prepared.options.parent).toBe(parent);
    const selection = open
      ? state.handlers.get("panel-menu:show")!(event, {
          x: 0,
          y: 0,
          items: [{ id: "open", label: "Open" }],
        })
      : undefined;
    const first = { preventDefault: vi.fn() };
    state.app.emit("before-quit", first);
    expect(first.preventDefault).not.toHaveBeenCalled();
    expect(prepared.isDestroyed()).toBe(true);
    expect(parent.isDestroyed()).toBe(false);
    if (selection) await expect(selection).resolves.toBeNull();
    expect(state.app.quit).not.toHaveBeenCalled();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(state.app.quit).not.toHaveBeenCalled();
    const second = { preventDefault: vi.fn() };
    state.app.emit("before-quit", second);
    expect(second.preventDefault).not.toHaveBeenCalled();
  },
);
