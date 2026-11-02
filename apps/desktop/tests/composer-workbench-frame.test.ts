import { expect, test, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { composerWorkbenchCallSchema } from "../src/main/plugin-surfaces/composer-workbench-policy";

test("opaque workbench calls validate methods and scope without a payload quota", () => {
  for (const value of [
    { kind: "exec", command: "anything" },
    { kind: "snapshot", projectId: "other" },
    {
      kind: "focusDraft",
      input: { workspaceKey: "canvas", draftId: "not-uuid", revision: 0 },
    },
  ])
    expect(composerWorkbenchCallSchema.safeParse(value).success).toBe(false);
  expect(
    composerWorkbenchCallSchema.parse({
      kind: "action",
      id: "x",
      value: "x".repeat(400001),
    }),
  ).toMatchObject({ value: "x".repeat(400001) });
  expect(composerWorkbenchCallSchema.parse({ kind: "snapshot" })).toEqual({
    kind: "snapshot",
  });
});

test("frame containment converts CSS pixels to window DIP without permitting overflow", () => {
  const service = Object.create(SurfaceService.prototype);
  const entry = { composerFrame: true, visible: false };
  Object.assign(service, { owned: () => entry });
  for (const zoom of [0.75, 1, 1.5, 2]) {
    const parent = {
      getContentSize: () => [900, 600],
      webContents: { getZoomFactor: () => zoom },
    };
    const bounds = {
      x: 0,
      y: 0,
      width: 900 / zoom,
      height: 600 / zoom,
      visible: true,
      mode: "light",
      accent: "blue",
      colors: {},
    };
    service.layout(parent as never, "frame", bounds as never);
    expect(entry.visible).toBe(true);
    service.layout(parent as never, "frame", {
      ...bounds,
      width: bounds.width + 1,
    } as never);
    expect(entry.visible).toBe(false);
    service.layout(parent as never, "frame", {
      ...bounds,
      visible: false,
    } as never);
    expect(entry.visible).toBe(false);
  }
});

test("frame dispatch derives its registered sender and rejects hidden/revoked/foreign surfaces", async () => {
  const service = Object.create(SurfaceService.prototype);
  const parent = { isDestroyed: () => false },
    sender = { isDestroyed: () => false };
  const entry = {
    id: "surface",
    owner: "plugin",
    projectId: "project",
    composerFrame: true,
    visible: true,
    parent,
    request: {
      id: "plugin.canvas",
      projectId: "project",
      sessionId: "",
      locale: "en",
    },
    view: { webContents: sender },
  };
  const descriptor = {
    id: "plugin.canvas",
    owner: "plugin",
    conversationView: {
      nativeComposer: true,
      nativeRequests: true,
      placement: "workbench",
    },
  };
  const plugins = {
    uiList: vi.fn(() => [descriptor]),
    canReadHistory: vi.fn(() => true),
  };
  const invoke = vi.fn(async () => "snapshot");
  Object.assign(service, {
    entries: new Map([[entry.id, entry]]),
    plugins,
    invoke,
  });
  expect(
    await service.composerWorkbenchCall(parent as never, entry.id, {
      kind: "snapshot",
    }),
  ).toBe("snapshot");
  expect(invoke).toHaveBeenCalledWith(sender);
  await expect(
    service.composerWorkbenchCall({} as never, entry.id, { kind: "snapshot" }),
  ).rejects.toThrow("Surface unavailable");
  entry.visible = false;
  await expect(
    service.composerWorkbenchCall(parent as never, entry.id, {
      kind: "snapshot",
    }),
  ).rejects.toThrow("hidden");
  entry.visible = true;
  plugins.canReadHistory.mockReturnValue(false);
  await expect(
    service.composerWorkbenchCall(parent as never, entry.id, {
      kind: "snapshot",
    }),
  ).rejects.toThrow("unavailable");
  expect(invoke).toHaveBeenCalledOnce();
});
