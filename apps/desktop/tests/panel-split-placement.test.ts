import { EventEmitter } from "node:events";
import type { ToolContext } from "@yomni/contracts";
import type { BrowserWindow, WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { withNativeWindow } from "../src/main/platform/native-window-context";

vi.mock("electron", () => ({
  app: { getLocale: () => "en" },
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));

function setup() {
  const owner = "example";
  const id = "example.panel";
  const context: ToolContext = {
    projectId: "project",
    sessionId: "session",
    runId: "ui",
    signal: new AbortController().signal,
  };
  const requestUi = vi.fn().mockResolvedValue({ title: "Panel" });
  const send = vi.fn<(channel: string, value: { split: { requestId: string } }) => void>();
  const sender = Object.assign(new EventEmitter(), { send }) as unknown as WebContents;
  const destroyed = vi.fn(() => false);
  const window = { isDestroyed: destroyed, webContents: sender } as unknown as BrowserWindow;
  const host: SurfaceService = Object.create(SurfaceService.prototype);
  Object.assign(host, {
    plugins: {
      uiList: () => [{ owner, id, slot: "yomni.ui.panel" }],
      commandLocale: () => "en",
    },
    requestUi,
    panelPlacements: new Map(),
  });
  const open = (target = "new-resource") => withNativeWindow(window, () =>
    host.openPluginPanel(owner, context, id, target, {
      splitFrom: { axis: "horizontal", resource: "original-resource" },
    }));
  return { context, destroyed, host, open, requestUi, send, sender };
}

it("awaits native placement of the rendered child beside its exact source", async () => {
  const { host, open, requestUi, send, sender } = setup();
  const done = vi.fn();
  const result = open().then(done);
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(requestUi).toHaveBeenCalledBefore(send);
  expect(done).not.toHaveBeenCalled();
  const [channel, event] = send.mock.calls[0]!;
  expect(channel).toBe("surfaces:open-panel");
  expect(event).toMatchObject({
    id: "example.panel",
    projectId: "project",
    sessionId: "session",
    resource: "new-resource",
    split: { resource: "original-resource", axis: "horizontal" },
  });
  const { requestId } = event.split;
  expect(() => host.resolvePanelPlacement({} as WebContents, requestId, true)).toThrow();
  host.resolvePanelPlacement(sender, requestId, true);
  await expect(result).resolves.toBeUndefined();
  expect(done).toHaveBeenCalledOnce();
});

it("rejects a missing source and never publishes a failed child render", async () => {
  const { host, open, requestUi, send, sender } = setup();
  await expect(open("original-resource")).rejects.toThrow("new conversation panel");
  requestUi.mockRejectedValueOnce(new Error("Could not start panel"));
  await expect(open()).rejects.toThrow("Could not start panel");
  expect(send).not.toHaveBeenCalled();
  const result = expect(open()).rejects.toThrow("Source panel is no longer available");
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  host.resolvePanelPlacement(sender, send.mock.calls[0]![1].split.requestId, false);
  await result;
});

it("rejects a destroyed origin before rendering a child", async () => {
  const { destroyed, open, requestUi, send } = setup();
  destroyed.mockReturnValue(true);
  await expect(open()).rejects.toThrow(/application window/i);
  expect(requestUi).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("cleans up the placement request when the origin renderer closes", async () => {
  const { host, open, send, sender } = setup();
  const result = expect(open()).rejects.toThrow("Source panel is no longer available");
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  const { requestId } = send.mock.calls[0]![1].split;
  sender.emit("destroyed");
  await result;
  expect(sender.listenerCount("destroyed")).toBe(0);
  expect(() => host.resolvePanelPlacement(sender, requestId, true)).toThrow("unavailable");
});
