import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { BrowserWindow, WebContents } from "electron";
import { bindSurfaceParent } from "../apps/desktop/src/main/plugin-surfaces/parent-listeners";

it("shares one listener per event across 32 guests and cleans up across reopen cycles", () => {
  const contents = new EventEmitter();
  const parent = Object.assign(new EventEmitter(), { webContents: contents });
  for (let cycle = 0; cycle < 3; cycle++) {
    const guests = Array.from({ length: 32 }, () => new EventEmitter());
    const callbacks = guests.map((guest) =>
      vi.fn(() => guest.emit("destroyed")),
    );
    guests.forEach((guest, index) =>
      bindSurfaceParent(
        parent as unknown as BrowserWindow,
        guest as WebContents,
        callbacks[index]!,
      ),
    );
    expect(contents.listenerCount("did-start-navigation")).toBe(1);
    expect(contents.listenerCount("render-process-gone")).toBe(1);
    expect(parent.listenerCount("closed")).toBe(1);
    guests[0]!.emit("destroyed");
    expect(contents.listenerCount("did-start-navigation")).toBe(1);
    contents.emit("render-process-gone");
    expect(callbacks[0]).not.toHaveBeenCalled();
    callbacks
      .slice(1)
      .forEach((callback) => expect(callback).toHaveBeenCalledOnce());
    expect(contents.listenerCount("did-start-navigation")).toBe(0);
    expect(contents.listenerCount("render-process-gone")).toBe(0);
    expect(parent.listenerCount("closed")).toBe(0);
  }
});

it("cleans up three guests after the native parent has been destroyed", () => {
  const parent = new EventEmitter();
  const contents = new EventEmitter();
  let destroyed = false;
  Object.defineProperty(parent, "webContents", {
    get() {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return contents;
    },
  });
  const guests = Array.from({ length: 3 }, () => new EventEmitter());
  const close = vi.fn();
  for (const guest of guests)
    bindSurfaceParent(parent as BrowserWindow, guest as WebContents, close);
  destroyed = true;
  parent.emit("closed");
  expect(close).toHaveBeenCalledTimes(3);
  for (const guest of guests)
    expect(() => guest.emit("destroyed")).not.toThrow();
  expect(contents.listenerCount("did-start-navigation")).toBe(0);
  expect(contents.listenerCount("render-process-gone")).toBe(0);
  expect(parent.listenerCount("closed")).toBe(0);
});

it("detaches an individually closed guest and only closes on main-frame navigation", () => {
  const contents = new EventEmitter();
  const parent = Object.assign(new EventEmitter(), { webContents: contents });
  const guest = new EventEmitter();
  const close = vi.fn();
  bindSurfaceParent(
    parent as unknown as BrowserWindow,
    guest as WebContents,
    close,
  );
  contents.emit("did-start-navigation", {}, "about:blank", false, false);
  expect(close).not.toHaveBeenCalled();
  contents.emit("did-start-navigation", {}, "about:blank", false, true);
  expect(close).toHaveBeenCalledOnce();
  guest.emit("destroyed");
  parent.emit("closed");
  contents.emit("render-process-gone");
  expect(close).toHaveBeenCalledOnce();
});
