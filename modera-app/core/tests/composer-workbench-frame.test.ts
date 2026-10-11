import { expect, test, vi } from "vitest";
import { runInNewContext } from "node:vm";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../apps/desktop/src/main/plugin-surfaces/surface-service";
import { composerWorkbenchCallSchema } from "../apps/desktop/src/main/plugin-surfaces/composer-workbench-policy";
import { composerWorkbenchBootstrap } from "../apps/desktop/src/main/plugin-surfaces/composer-workbench-bootstrap";
import { composerSlot } from "../apps/desktop/src/renderer/src/features/plugin-ui/composer-slot";

test("opaque workbench calls reject unknown methods, arbitrary scope and unbounded data", () => {
  for (const value of [
    { kind: "exec", command: "anything" },
    { kind: "snapshot", projectId: "other" },
    {
      kind: "focusDraft",
      input: { workspaceKey: "canvas", draftId: "not-uuid", revision: 0 },
    },
    { kind: "action", id: "x", value: "x".repeat(400001) },
  ])
    expect(composerWorkbenchCallSchema.safeParse(value).success).toBe(false);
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

test("native input slots cannot cover host chrome or carry styles", () => {
  const slot = {
    draftId: "22222222-2222-4222-8222-222222222222",
    revision: 0,
    x: 10,
    y: 20,
    width: 460,
    height: 290,
  };
  expect(composerSlot(slot, 800, 600)).toEqual(slot);
  for (const invalid of [
    { ...slot, x: -1 },
    { ...slot, x: 500 },
    { ...slot, width: 1000 },
    { ...slot, height: Infinity },
    { ...slot, revision: -1 },
    { ...slot, style: "position:fixed" },
  ])
    expect(composerSlot(invalid, 800, 600)).toBeNull();
});

test("scaled native slots validate logical input bounds and physical frame containment", () => {
  const base = {
    draftId: "22222222-2222-4222-8222-222222222222",
    revision: 0,
    x: 10,
    y: 20,
  };
  for (const scale of [0.2, 0.5, 1, 2]) {
    const slot = { ...base, width: 456 * scale, height: 290 * scale, scale };
    expect(composerSlot(slot, 1000, 700)).toEqual(slot);
  }
  for (const scale of [null, "1", 0, 0.1, 2.01, Infinity, NaN])
    expect(
      composerSlot({ ...base, width: 456, height: 290, scale }, 1000, 700),
    ).toBeNull();
  expect(
    composerSlot({ ...base, width: 100, height: 100, scale: 1 }, 1000, 700),
  ).toBeNull();
  expect(
    composerSlot(
      { ...base, width: 912, height: 580, scale: 2, x: 100 },
      1000,
      700,
    ),
  ).toBeNull();
});

test("standalone frame bootstrap only accepts its parent token and correlates replies", async () => {
  let listener: (event: { source: unknown; data: unknown }) => void = () => {};
  const parent = { postMessage: vi.fn() },
    window: Record<string, any> = {
      addEventListener: (_: string, fn: typeof listener) => {
        listener = fn;
      },
    };
  runInNewContext(composerWorkbenchBootstrap, {
    window,
    parent,
    Map,
    Set,
    Promise,
    Error,
    Object,
    setTimeout,
    clearTimeout,
  });
  expect(parent.postMessage).toHaveBeenCalledWith(
    { type: "modera:workbench-ready" },
    "*",
  );
  listener({
    source: parent,
    data: { type: "modera:workbench-init", token: "scoped" },
  });
  const promise = window.moderaPlugin.snapshot();
  await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledTimes(2));
  const call = parent.postMessage.mock.calls.at(-1)![0];
  expect(call).toMatchObject({
    type: "modera:workbench-call",
    token: "scoped",
    call: { kind: "snapshot" },
  });
  listener({
    source: {},
    data: {
      type: "modera:workbench-reply",
      token: "scoped",
      id: call.id,
      value: "forged",
    },
  });
  listener({
    source: parent,
    data: {
      type: "modera:workbench-reply",
      token: "scoped",
      id: call.id,
      value: "verified",
    },
  });
  expect(await promise).toBe("verified");
  expect(window).not.toHaveProperty("modera");
  await expect(window.moderaPlugin.openFile("anything")).rejects.toThrow(
    "not available",
  );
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
