import { expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { PageContainers } from "../src/main/web-preview/page-containers";

function fixture() {
  const parent = {
    id: 1,
    getContentSize: () => [800, 600],
    isDestroyed: () => true,
  };
  // Exercise the actual admission path without spawning native windows.
  const service = Object.create(SurfaceService.prototype);
  service.entries = new Map();
  service.attachments = [];
  service.nativePanels = new Map();
  service.conversations = { get: async () => ({ projectId: "p" }) };
  service.plugins = {
    uiList: () => [
      { id: "panel", slot: "yomni.ui.panel" },
      { id: "tool", slot: "yomni.tool.result" },
      { id: "workbench", slot: "yomni.ui.workbench" },
    ],
  };
  let next = 0;
  service.create = vi.fn(async (_parent, request) => {
    const id = String(++next);
    service.entries.set(id, {
      id,
      parent,
      owner: request.id,
      request,
      projectId: "kind" in request ? (request.projectId ?? "") : "p",
      view: {
        setVisible: vi.fn(),
        webContents: {
          isDestroyed: () => false,
          close: vi.fn(),
          send: vi.fn(),
          executeJavaScript: vi.fn().mockResolvedValue(undefined),
        },
      },
      slot:
        "kind" in request
          ? "yomni.ui.settings"
          : request.id === "panel"
            ? "yomni.ui.panel"
            : "yomni.tool.result",
    });
    return id;
  });
  return { parent, service };
}

it("releases every native page container before its parent closes and only once", () => {
  const { service } = fixture();
  service.attachments = new Set();
  service.resizeGuide = { dispose: vi.fn() };
  const parent = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    webContents: { send: vi.fn(), getZoomFactor: () => 1 },
  });
  const containers = new PageContainers(service);
  const closed = vi.fn();
  containers.onClose = closed;
  const firstRelease = vi.fn();
  const remountRelease = vi.fn();
  const secondRelease = vi.fn();
  const binding = {
    parent: parent as unknown as Electron.BrowserWindow,
    owner: "example.browser",
    projectId: "",
    request: {
      id: "example.panel",
      sessionId: "",
      locale: "en",
      resource: "first",
    },
    assert: vi.fn(),
    release: firstRelease,
  };
  containers.bind("first", binding);
  containers.bind("remount", { ...binding, release: remountRelease });
  containers.bind("second", {
    ...binding,
    request: { ...binding.request, resource: "second" },
    release: secondRelease,
  });
  const pages = [containers.get("first"), containers.get("second")];
  const closeCallbacks = [...service.nativePanels.values()].map((panel) => {
    panel.close = vi.fn(panel.close);
    return panel.close;
  });
  expect(closeCallbacks).toHaveLength(2);

  service.disposeAll();

  expect(service.nativePanels.size).toBe(0);
  for (const close of closeCallbacks) expect(close).toHaveBeenCalledOnce();
  expect(closed.mock.calls.map(([page]) => page)).toEqual(pages);
  for (const release of [firstRelease, remountRelease, secondRelease])
    expect(release).toHaveBeenCalledOnce();
  for (const token of ["first", "remount", "second"])
    expect(() => containers.get(token)).toThrow("Browser panel unavailable");

  service.disposeAll();
  parent.emit("closed");
  for (const close of closeCallbacks) expect(close).toHaveBeenCalledOnce();
  expect(closed).toHaveBeenCalledTimes(2);
  for (const release of [firstRelease, remountRelease, secondRelease])
    expect(release).toHaveBeenCalledOnce();
});

it("waits for the real page scope response beyond three seconds and still honours cancellation", async () => {
  vi.useFakeTimers();
  try {
    const { service } = fixture();
    const contents = Object.assign(new EventEmitter(), { send: vi.fn() });
    service.pageScopeRequests = new Map();
    service.navigationWindow = () => ({ webContents: contents });
    const controller = new AbortController();
    const context = {
      projectId: "p",
      sessionId: "",
      runId: "",
      signal: controller.signal,
    };
    let settled = false;
    const pending = service.currentPageContext(context).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toBe(false);
    const request = contents.send.mock.calls[0]![1];
    service.resolvePageScope(contents, request.requestId, "selected-chat");
    await expect(pending).resolves.toMatchObject({
      projectId: "p",
      sessionId: "selected-chat",
    });
    const cancelled = service.currentPageContext(context);
    controller.abort(new Error("user cancelled"));
    await expect(cancelled).rejects.toThrow("user cancelled");
    expect(service.pageScopeRequests.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("does not allocate a native frontend surface for a workbench", async () => {
  const { parent, service } = fixture();
  // The workbench guard lives in create. Use the real admission path.
  delete service.create;
  await expect(
    service.mount(parent, { id: "workbench", sessionId: "s" }),
  ).rejects.toThrow("Workbenches render directly in the host");
  expect(service.entries.size).toBe(0);
});

it("makes native glass surfaces transparent and restores opaque themes", async () => {
  const { parent, service } = fixture();
  service.attachments = [];
  const id = await service.mount(parent, { id: "panel", sessionId: "s" });
  const entry = service.entries.get(id);
  Object.assign(entry.view, {
    setBackgroundColor: vi.fn(),
    getVisible: () => false,
    setBounds: vi.fn(),
  });
  entry.view.webContents.isLoadingMainFrame = () => false;
  entry.themeReady = true;
  const bounds = {
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    visible: true,
    accent: "#ef6624",
    colors: {
      page: "#17191d",
      card: "#20232a",
      control: "#252830",
      soft: "#26282d",
      ink: "#ecedf0",
      line: "#383b43",
    },
    components: { surface: "glass", radius: 10, borderWidth: 1 },
  };
  service.layout(parent, id, bounds);
  await vi.waitFor(() => expect(entry.themeReady).toBe(true));
  expect(entry.view.setBackgroundColor).toHaveBeenLastCalledWith("#00000000");
  expect(entry.view.webContents.executeJavaScript.mock.calls[0][0]).toContain(
    "background-color:transparent!important",
  );
  service.layout(parent, id, {
    ...bounds,
    components: { ...bounds.components, surface: "flat" },
  });
  await vi.waitFor(() => expect(entry.themeReady).toBe(true));
  expect(entry.view.setBackgroundColor).toHaveBeenLastCalledWith("#17191d");
});

it("admits more than eight persistent tabs alongside settings and tool UI", async () => {
  const { parent, service } = fixture();
  for (let i = 0; i < 24; i++)
    await service.mount(parent, { id: "panel", sessionId: "s" });
  await expect(
    service.mount(parent, { kind: "settings", id: "settings" }),
  ).resolves.toBeDefined();
  await expect(
    service.mount(parent, { id: "tool", sessionId: "s" }),
  ).resolves.toBeDefined();
  await expect(
    service.mount(parent, { id: "panel", sessionId: "s" }),
  ).resolves.toBeDefined();
  service.entries.delete("1");
  await expect(
    service.mount(parent, { id: "panel", sessionId: "s" }),
  ).resolves.toBeDefined();
});

it("serializes overlapping snapshots and actions without rejecting normal concurrency", async () => {
  const { service } = fixture();
  const sender = {};
  const entry = {
    id: "s",
    view: { webContents: sender },
    request: { id: "panel", sessionId: "s" },
    calls: 0,
    lastCall: 0,
  };
  service.entries.set("s", entry);
  let active = 0;
  let peak = 0;
  service.requestUi = vi.fn(async () => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active--;
    return { title: "ok" };
  });
  await Promise.all(
    Array.from({ length: 96 }, (_, i) =>
      service.invoke(sender, i % 2 ? { id: "visit" } : undefined),
    ),
  );
  expect(peak).toBe(1);
  expect(service.requestUi).toHaveBeenCalledTimes(96);
  expect(service.entries.get("s").queuedRequests).toBe(0);
});

it("releases failed requests and rejects queued work after the surface closes", async () => {
  const { service } = fixture();
  const sender = {};
  service.entries.set("s", {
    id: "s",
    view: { webContents: sender },
    request: { id: "panel" },
    calls: 0,
    lastCall: 0,
  });
  service.requestUi = vi
    .fn()
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValue({ title: "ok" });
  const results = await Promise.allSettled([
    service.invoke(sender),
    service.invoke(sender),
  ]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
  service.requestUi.mockImplementation(async () => {
    service.entries.delete("s");
    return {};
  });
  const closed = await Promise.allSettled([
    service.invoke(sender),
    service.invoke(sender),
  ]);
  expect(
    closed.every(
      (r) => r.status === "rejected" && r.reason.message === "Frontend closed",
    ),
  ).toBe(true);
});

it("admits inline mounts beyond the former capacity and recovers after failure", async () => {
  const { parent, service } = fixture();
  const rejects: ((reason: Error) => void)[] = [];
  service.create.mockImplementation(
    () =>
      new Promise((_resolve, fail) => {
        rejects.push(fail);
      }),
  );
  const pending = Array.from({ length: 48 }, () =>
    service.mount(parent, { id: "tool", sessionId: "s" }),
  );
  const failures = pending.map((item) =>
    expect(item).rejects.toThrow("load failed"),
  );
  await vi.waitFor(() => expect(rejects).toHaveLength(48));
  rejects.forEach((reject) => reject(new Error("load failed")));
  await Promise.all(failures);
  service.create.mockResolvedValue("recovered");
  await expect(
    service.mount(parent, { id: "tool", sessionId: "s" }),
  ).resolves.toBe("recovered");
});

it("gives overlapping settings mounts independent lifetimes", async () => {
  const { parent, service } = fixture();
  const first = await service.mount(parent, {
    kind: "settings",
    id: "settings",
    projectId: "p",
    locale: "en",
  });
  const second = await service.mount(parent, {
    kind: "settings",
    id: "settings",
    projectId: "p",
    locale: "en",
  });
  expect(second).not.toBe(first);
  const retained = service.entries.get(second).view.webContents;
  const closed = service.entries.get(first).view.webContents;
  service.close(parent, first);
  expect(closed.close).toHaveBeenCalledOnce();
  expect(retained.close).not.toHaveBeenCalled();
  expect(service.entries.has(second)).toBe(true);
  const reopened = await service.mount(parent, {
    kind: "settings",
    id: "settings",
    projectId: "p",
    locale: "zh-CN",
  });
  expect(reopened).not.toBe(first);
  expect(service.create).toHaveBeenCalledTimes(3);
  expect(service.entries.get(reopened).request.locale).toBe("zh-CN");
  for (let i = 0; i < 12; i++)
    await expect(
      service.mount(parent, {
        kind: "settings",
        id: `settings-${i}`,
        projectId: "p",
        locale: "en",
      }),
    ).resolves.toBeDefined();
});
