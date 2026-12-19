import { expect, it, vi } from "vitest";
import { WebContentsView } from "electron";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
vi.mock("../src/main/plugin-surfaces/create-frontend-view", () => ({
  createFrontendView: vi.fn(),
  replaceDevelopmentFrontendAssets: vi.fn(),
}));
import { createFrontendView } from "../src/main/plugin-surfaces/create-frontend-view";
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";

function fixture() {
  const service = Object.create(SurfaceService.prototype);
  const parent = {
    isDestroyed: vi.fn(() => false),
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    webContents: { send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  };
  const contents = {
    isDestroyed: () => false,
    close: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    loadURL: vi.fn(async () => {}),
  };
  const view = Object.assign(new WebContentsView(), {
    webContents: contents,
    setVisible: vi.fn(),
  });
  vi.mocked(createFrontendView)
    .mockReset()
    .mockResolvedValue({ view, url: "about:blank" } as never);
  const port = { close: vi.fn(), snapshot: vi.fn(() => ({ id: "old-pty" })) };
  const descriptor = {
    id: "yomni.terminal.panel",
    owner: "yomni.terminal",
    slot: "yomni.ui.panel",
    frontend: "terminal",
    nativeCapabilities: ["terminal"],
  };
  const plugins = {
    list: vi.fn(() => ({ plugins: [] })),
    uiList: vi.fn(() => [descriptor]),
    configurationDirectory: vi.fn(async () => "root-a"),
    frontend: vi.fn(() => ({})),
    bindTerminal: vi.fn((_request: unknown, _context: unknown) => port),
  };
  Object.assign(service, {
    entries: new Map(),
    attachments: new Set(),
    plugins,
    scopeResolver: {
      context: async () => ({
        projectId: "a",
        sessionId: "session-a",
        workspacePath: "root-a",
        source: "project",
      }),
    },
    requestUi: vi.fn(async () => ({ title: "Terminal", children: [] })),
  });
  const request = {
    id: descriptor.id,
    sessionId: "session-a",
    locale: "en",
    resource: "manual-a",
  };
  return {
    service,
    parent,
    plugins,
    port,
    view,
    contents,
    request,
    create: () => service.create(parent, request),
  };
}
it.each(["assets", "view", "window", "mount"])(
  "releases the rendered terminal when %s setup fails",
  async (failure) => {
    const f = fixture();
    if (failure === "assets")
      f.plugins.frontend.mockImplementation(() => {
        throw new Error("Assets failed");
      });
    if (failure === "view")
      vi.mocked(createFrontendView).mockRejectedValue(new Error("View failed"));
    if (failure === "window") f.parent.isDestroyed.mockReturnValue(true);
    if (failure === "mount")
      f.parent.contentView.addChildView.mockImplementation(() => {
        throw new Error("Mount failed");
      });
    // Registered surfaces are released through the existing close observer.
    f.service.attach({
      layout() {},
      close() {
        f.port.close();
      },
    });
    await expect(f.create()).rejects.toThrow();
    expect(f.port.close).toHaveBeenCalledOnce();
    expect(f.service.entries.size).toBe(0);
    if (failure === "window" || failure === "mount")
      expect(f.contents.close).toHaveBeenCalledOnce();
    expect(f.plugins.bindTerminal.mock.calls[0]?.[1]).toMatchObject({
      workspacePath: "root-a",
      sessionId: "session-a",
      projectId: "a",
    });
  },
);
it("a mounted terminal transfers lifecycle ownership and closes only on disposal", async () => {
  const f = fixture();
  f.service.attach({
    layout() {},
    close() {
      f.port.close();
    },
  });
  const id = await f.create();
  expect(f.port.close).not.toHaveBeenCalled();
  f.service.dispose(f.service.entries.get(id));
  expect(f.port.close).toHaveBeenCalledOnce();
});
it("mounts a scoped native view without querying unrelated plugins or resolving its scope twice", async () => {
  const f = fixture();
  const context = vi.spyOn(f.service.scopeResolver, "context");
  const id = await f.service.mount(f.parent, f.request);
  expect(context).toHaveBeenCalledOnce();
  expect(f.plugins.list).not.toHaveBeenCalled();
  expect(f.plugins.uiList).toHaveBeenCalledWith("a", "session-a", f.request.id);
  f.service.dispose(f.service.entries.get(id));
});

it("legacy terminal pages without a plugin port keep their native creation path", async () => {
  const f = fixture();
  f.plugins.bindTerminal.mockImplementation(() => {
    throw new Error("No plugin port");
  });
  await f.create();
  expect(f.port.close).not.toHaveBeenCalled();
});

it("does not mount a revoked terminal when the plugin re-enables before view creation completes", async () => {
  const f = fixture();
  let release!: (value: never) => void;
  const waiting = new Promise<never>((resolve) => {
    release = resolve;
  });
  vi.mocked(createFrontendView).mockReturnValue(waiting);
  const creating = f.create();
  const rejected = expect(creating).rejects.toThrow(/unavailable/);
  await vi.waitFor(() => expect(createFrontendView).toHaveBeenCalled());
  // A visible descriptor cannot authorize mounting the old terminal generation.
  f.port.snapshot.mockImplementation(() => {
    throw new Error("Terminal tab unavailable");
  });
  release({ view: f.view, url: "about:blank" } as never);
  await rejected;
  expect(f.service.entries.size).toBe(0);
  expect(f.parent.contentView.addChildView).not.toHaveBeenCalled();
  expect(f.plugins.bindTerminal).toHaveBeenCalledOnce();
  expect(f.port.close).toHaveBeenCalledOnce();
  expect(f.contents.close).toHaveBeenCalledOnce();
});
