import { nativeWorkspaceFixture } from "./fixtures/native-workspace";
import { expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { PanelBinding } from "../src/main/plugin-surfaces/panel-binding";
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";

it("revokes old leases even after a cached page resumes", () => {
  const binding = new PanelBinding();
  const old = binding.capture();
  binding.suspend();
  expect(old.signal.aborted).toBe(true);
  expect(old.signal.reason).toMatchObject({ code: "CANCELLED" });
  expect(() => binding.capture()).toThrow("revoked");
  binding.resume();
  expect(() => binding.assert(old.epoch)).toThrow("revoked");
  expect(() => binding.assert(old.epoch)).toThrow(
    expect.objectContaining({ code: "CANCELLED" }),
  );
  expect(binding.capture().signal.aborted).toBe(false);
});

function fixture() {
  const service = Object.create(SurfaceService.prototype);
  const parent = {
    id: 1,
    isDestroyed: () => false,
    getContentSize: () => [1200, 800],
    webContents: { send: vi.fn() },
    contentView: { removeChildView: vi.fn() },
  };
  service.entries = new Map();
  service.nativePanels = new Map();
  service.attachments = [];
  service.pending = new Map();
  service.validateProject = (id: string) => {
    if (!["a", "b"].includes(id)) throw new Error("Unknown project");
  };
  service.plugins = {
    uiList: () => [
      {
        id: "example.panel",
        owner: "example",
        slot: "yomni.ui.panel",
        frontend: "main",
        scope: "project",
      },
    ],
    canReadWorkspace: () => true,
    configurationDirectory: vi.fn(async () => "unused"),
  };
  service.requestUi = vi.fn(async () => ({ title: "Panel", children: [] }));
  let next = 0;
  service.create = vi.fn(async (_parent, request) => {
    const id = String(++next);
    const sender = {
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      executeJavaScript: vi.fn(async () => {}),
      send: vi.fn(),
      close: vi.fn(),
    };
    let visible = false;
    service.entries.set(id, {
      id,
      parent,
      request,
      owner: "example",
      projectId: request.projectId,
      slot: "yomni.ui.panel",
      panelGroup: id,
      panelBinding: new PanelBinding(),
      workspacePath: await service.plugins.configurationDirectory(
        request.projectId,
        request.sessionId,
      ),
      calls: 0,
      ready: true,
      themeReady: true,
      lastCall: 0,
      view: {
        webContents: sender,
        getVisible: () => visible,
        setVisible: vi.fn((value) => {
          visible = value;
        }),
        setBounds: vi.fn(),
        setBackgroundColor: vi.fn(),
      },
    });
    return id;
  });
  return { service, parent };
}

it("caches distinct project pages and reuses the original page when returning", async () => {
  const { service, parent } = fixture();
  const request = (projectId: string) => ({
    id: "example.panel",
    projectId,
    sessionId: "",
    locale: "zh",
  });
  const a = await service.mount(parent, request("a"));
  const entryA = service.entries.get(a);
  const old = entryA.panelBinding.capture();
  const b = await service.switchPanel(parent, a, request("b"));
  expect(old.signal.aborted).toBe(true);
  expect(entryA.view.webContents.close).not.toHaveBeenCalled();
  expect(() => service.assertGuestActive(entryA.view.webContents)).toThrow(
    "revoked",
  );
  expect(await service.switchPanel(parent, b, request("a"))).toBe(a);
  expect(service.create).toHaveBeenCalledTimes(2);
  expect(() => entryA.panelBinding.assert(old.epoch)).toThrow("revoked");
  expect(entryA.projectId).toBe("a");
  expect(service.entries.get(b).projectId).toBe("b");
  service.close(parent, a);
  expect(service.entries.size).toBe(0);
});

it("closes a settings view and cancels its requests without closing another view", async () => {
  const { service, parent } = fixture();
  const request = {
    id: "example.panel",
    projectId: "a",
    sessionId: "",
    locale: "en",
  };
  const first = await service.mount(parent, request);
  const second = await service.mount(parent, { ...request, projectId: "b" });
  const entry = service.entries.get(first);
  entry.slot = "yomni.ui.settings";
  entry.request = {
    kind: "settings",
    id: "example",
    projectId: null,
    locale: "en",
  };
  entry.publicController = new AbortController();
  service.close(parent, first);
  expect(entry.publicController.signal.aborted).toBe(true);
  expect(entry.publicController.signal.reason).toMatchObject({
    name: "AbortError",
  });
  expect(entry.view.webContents.close).toHaveBeenCalledOnce();
  expect(service.entries.has(first)).toBe(false);
  expect(service.entries.has(second)).toBe(true);
  expect(
    service.entries.get(second).view.webContents.close,
  ).not.toHaveBeenCalled();
  service.close(parent, second);
});

it("cancels admitted command workspace resolution while its old lookup is pending", async () => {
  const { service, parent } = fixture();
  const id = await service.mount(parent, {
    id: "example.panel",
    projectId: "a",
    sessionId: "",
    locale: "zh",
  });
  const sender = service.entries.get(id).view.webContents;
  let finish!: (value: string) => void;
  service.plugins.configurationDirectory.mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const read = service.currentWorkspace(sender, 0, false);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  service.suspendPanel(parent, id);
  await expect(read).rejects.toMatchObject({
    code: "CANCELLED",
    message: "Panel workspace binding revoked",
  });
  finish("old-directory");
  expect(service.entries.get(id).panelBinding.epoch).toBe(1);
});

it("retains revoked source pixels through cold loading and commits only a ready destination", async () => {
  const { service, parent } = fixture();
  const request = (projectId: string) => ({
    id: "example.panel",
    projectId,
    sessionId: "",
    locale: "zh",
  });
  const a = await service.mount(parent, request("a"));
  const entryA = service.entries.get(a);
  const bounds = { visible: true, x: 0, y: 0, width: 100, height: 100 };
  service.layout(parent, a, bounds);
  const create = service.create.getMockImplementation();
  service.create.mockImplementation(async (...args: unknown[]) => {
    const id = await create(...args);
    service.entries.get(id).ready = false;
    return id;
  });
  let finish!: (value: unknown) => void;
  service.requestUi.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const switching = service.switchPanel(parent, a, request("b"));
  expect(entryA.panelBinding.active).toBe(false);
  expect(entryA.view.getVisible()).toBe(true);
  expect(() => service.assertGuestActive(entryA.view.webContents)).toThrow(
    "revoked",
  );
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  finish({ title: "Panel", children: [] });
  const b = await switching;
  const entryB = service.entries.get(b);
  expect(entryA.view.getVisible()).toBe(true);
  expect(entryB.view.getVisible()).toBe(false);
  service.layout(parent, b, { ...bounds, visible: false });
  expect(entryA.view.getVisible()).toBe(false);
  service.layout(parent, b, bounds);
  expect(entryA.view.getVisible()).toBe(true);
  expect(entryA.view.webContents.executeJavaScript).toHaveBeenCalledWith(
    "document.documentElement.inert = true",
  );
  service.ready(entryB.view.webContents);
  expect(entryB.view.getVisible()).toBe(true);
  expect(entryA.view.getVisible()).toBe(false);
  expect(entryA.presenting).toBeUndefined();
  expect(entryB.view.setVisible.mock.invocationCallOrder.at(-1)).toBeLessThan(
    entryA.view.setVisible.mock.invocationCallOrder.at(-1),
  );
  service.requestUi.mockClear();
  const old = entryB.panelBinding.capture();
  expect(await service.switchPanel(parent, b, request("b"))).toBe(b);
  expect(old.signal.aborted).toBe(false);
  expect(service.requestUi).not.toHaveBeenCalled();
  const previousFinish = finish;
  const returning = service.switchPanel(parent, b, request("a"));
  await vi.waitFor(() => expect(finish).not.toBe(previousFinish));
  finish({ title: "Panel", children: [] });
  expect(await returning).toBe(a);
  expect(entryA.view.getVisible()).toBe(true);
  expect(entryB.view.getVisible()).toBe(false);
  service.requestUi.mockRejectedValueOnce(new Error("Provider failed"));
  entryB.themeReady = true;
  await expect(service.switchPanel(parent, a, request("b"))).rejects.toThrow(
    "Provider failed",
  );
  expect(entryB.presenting).toBeUndefined();
  expect(entryB.view.setVisible).toHaveBeenLastCalledWith(false);
  expect(entryB.panelBinding.active).toBe(false);
  expect(entryA.view.getVisible()).toBe(false);
});

it("shows an initially hidden panel even when hidden guests receive no animation frames", async () => {
  const { service, parent } = fixture();
  const id = await service.mount(parent, {
    id: "example.panel",
    projectId: "a",
    sessionId: "",
    locale: "zh",
  });
  const entry = service.entries.get(id);
  entry.themeReady = false;
  const style = { textContent: "" };
  const requestAnimationFrame = vi.fn();
  entry.view.webContents.executeJavaScript.mockImplementation(
    (source: string) =>
      Promise.resolve(
        runInNewContext(source, {
          requestAnimationFrame,
          document: { getElementById: () => style },
        }),
      ),
  );
  service.layout(parent, id, {
    visible: true,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    accent: "#8844ff",
    mode: "light",
    colors: { page: "#ffffff", ink: "#111111" },
  });
  await Promise.resolve();
  await Promise.resolve();
  const visible = entry.view.getVisible();
  service.close(parent, id);
  expect(style.textContent).toContain("#ffffff");
  expect(visible).toBe(true);
});

it("does not hide an already themed page or inject duplicate themes during a pending update", async () => {
  const { service, parent } = fixture();
  const a = await service.mount(parent, {
    id: "example.panel",
    projectId: "a",
    sessionId: "",
    locale: "zh",
  });
  const entry = service.entries.get(a);
  const bounds = { visible: true, x: 0, y: 0, width: 100, height: 100 };
  service.layout(parent, a, bounds);
  let finish!: () => void;
  entry.view.webContents.executeJavaScript.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const themed = { ...bounds, accent: "#ffffff", mode: "dark" };
  entry.view.setVisible.mockClear();
  service.layout(parent, a, themed);
  service.layout(parent, a, { ...themed, width: 101 });
  expect(entry.view.webContents.executeJavaScript).toHaveBeenCalledOnce();
  expect(entry.view.setVisible).not.toHaveBeenCalledWith(false);
  finish();
  await Promise.resolve();
  expect(entry.themePendingSignature).toBeUndefined();
});

it("does not broadcast business refreshes to suspended project pages", async () => {
  const { service, parent } = fixture();
  const id = await service.mount(parent, {
    id: "example.panel",
    projectId: "a",
    sessionId: "",
    locale: "zh",
  });
  const entry = service.entries.get(id);
  service.suspendPanel(parent, id);
  entry.view.webContents.send.mockClear();
  service.frontendChanged(entry);
  expect(entry.view.webContents.send).not.toHaveBeenCalled();
});
it("refuses cross-project sessions and unavailable providers without restoring old authority", async () => {
  const { service, parent } = fixture();
  const workspaces = await nativeWorkspaceFixture();
  const conversation = await workspaces.create("a");
  service.scopeResolver = workspaces.contexts;
  const id = await service.mount(parent, {
    id: "example.panel",
    projectId: "a",
    sessionId: "",
    locale: "zh",
  });
  await expect(
    service.switchPanel(parent, id, {
      id: "example.panel",
      projectId: "b",
      sessionId: conversation.id,
      locale: "zh",
    }),
  ).rejects.toThrow("Conversation scope changed");
  expect(service.entries.get(id).panelBinding.active).toBe(false);
  service.plugins.uiList = () => [];
  await expect(
    service.switchPanel(parent, id, {
      id: "example.panel",
      projectId: "b",
      sessionId: "",
      locale: "zh",
    }),
  ).rejects.toThrow("Panel unavailable");
  expect(service.create).toHaveBeenCalledTimes(1);
});
it("bounds inactive project pages and closes the entire cache when the tab closes", async () => {
  const { service, parent } = fixture();
  service.validateProject = () => {};
  let id = await service.mount(parent, {
    id: "example.panel",
    projectId: "p0",
    sessionId: "",
    locale: "zh",
  });
  const first = service.entries.get(id);
  for (let index = 1; index <= 10; index++)
    id = await service.switchPanel(parent, id, {
      id: "example.panel",
      projectId: `p${index}`,
      sessionId: "",
      locale: "zh",
    });
  expect(service.entries.size).toBe(9);
  expect(first.view.webContents.close).toHaveBeenCalledOnce();
  expect(service.entries.get(id).panelBinding.active).toBe(true);
  service.close(parent, id);
  expect(service.entries.size).toBe(0);
});

it("separates task workspaces in the same project and restores each original page", async () => {
  const { service, parent } = fixture();
  const workspaces = await nativeWorkspaceFixture();
  const normal = await workspaces.withWorkspace("a");
  const task = await workspaces.withWorkspace("a");
  const otherNormal = await workspaces.create("a");
  await workspaces.contexts.bind("a", otherNormal.id, {
    resourceId: (
      await workspaces.contexts.snapshot(
        "a",
        [normal.path],
        normal.conversation.id,
      )
    ).current!.resourceId,
    path: normal.path,
  });
  service.scopeResolver = workspaces.contexts;
  service.plugins.configurationDirectory.mockImplementation(
    async (_project: string, session: string) =>
      (
        await workspaces.contexts.context({
          projectId: "a",
          sessionId: session,
        })
      ).path,
  );
  const request = (sessionId: string) => ({
    id: "example.panel",
    projectId: "a",
    sessionId,
    locale: "en",
  });
  const a = await service.mount(parent, request(normal.conversation.id));
  const taskPage = await service.switchPanel(
    parent,
    a,
    request(task.conversation.id),
  );
  expect(taskPage).not.toBe(a);
  expect(
    await service.switchPanel(parent, taskPage, request(otherNormal.id)),
  ).toBe(a);
  expect(service.create).toHaveBeenCalledTimes(2);
  service.close(parent, a);
});

it("refuses data access when the physical directory changes under an existing page", async () => {
  const { service, parent } = fixture();
  const id = await service.mount(parent, {
    id: "example.panel",
    projectId: "a",
    sessionId: "",
    locale: "en",
  });
  service.plugins.configurationDirectory.mockResolvedValue("new-directory");
  await expect(
    service.currentWorkspace(service.entries.get(id).view.webContents),
  ).rejects.toThrow("directory changed");
  service.close(parent, id);
});

it("propagates cancellation to old snapshot/actions and never returns their stale result", async () => {
  const { service, parent } = fixture();
  const id = await service.mount(parent, {
    id: "example.panel",
    projectId: "a",
    sessionId: "",
    locale: "zh",
  });
  let finish!: (value: unknown) => void;
  let signal!: AbortSignal;
  service.requestUi.mockImplementation(
    (_request: unknown, received: AbortSignal) => {
      signal = received;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  );
  const request = service.invoke(
    service.entries.get(id).view.webContents,
    undefined,
    0,
  );
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  service.suspendPanel(parent, id);
  expect(signal.aborted).toBe(true);
  await expect(request).rejects.toThrow("revoked");
  finish({ title: "Old data", children: [] });
});

it("command/context resolve a bound directory without file permission; legacy workspace reads still require it", async () => {
  const service = Object.create(SurfaceService.prototype);
  const sender = {};
  const entry = {
    projectId: "a",
    workspacePath: "root-a",
    owner: "yomni.terminal",
    view: { webContents: sender },
    request: { id: "yomni.terminal.panel", sessionId: "session-a" },
  };
  service.workspaceGuest = (_sender: unknown, requireFileRead = true) => {
    if (requireFileRead) throw new Error("File permission required");
    return entry;
  };
  service.plugins = {
    configurationDirectory: async () => "root-a",
    uiList: () => [
      {
        id: "yomni.terminal.panel",
        owner: "yomni.terminal",
        commands: ["yomni.terminal.list"],
      },
    ],
  };
  service.entries = new Map([[undefined, entry]]);
  service.beginRequest = async () => () => {};
  service.plugins.uiCommand = vi.fn(async () => ({ terminals: [] }));
  await expect(
    service.currentWorkspace(sender, 0, false),
  ).resolves.toMatchObject({ path: "root-a" });
  await expect(
    service.executeCommand(sender, "yomni.terminal.list", {}, 0),
  ).resolves.toEqual({ terminals: [] });
  await expect(service.currentWorkspace(sender, 0)).rejects.toThrow(
    "File permission required",
  );
});
