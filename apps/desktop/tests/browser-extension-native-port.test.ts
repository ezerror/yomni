import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ sessions: new Map<string, any>() }));
vi.mock("electron", () => ({
  session: { fromPartition: (name: string) => state.sessions.get(name) },
  BrowserWindow: class {},
  WebContentsView: class {},
  app: {},
  clipboard: {},
  dialog: {},
  ipcMain: {},
  shell: {},
}));
vi.mock("electron-chrome-extensions", () => ({
  ElectronChromeExtensions: class {},
}));
import { WebPreviewService } from "../src/main/web-preview/web-preview-service";
import { PageContainers } from "../src/main/web-preview/page-containers";
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { PanelBinding } from "../src/main/plugin-surfaces/panel-binding";

it("loads into the caller session and unloads native resources only when that owner generation stops", async () => {
  const loaded = new Map<string, any>();
  const extension = {
    id: "a".repeat(32),
    name: "Fixture",
    version: "1",
    manifest: { manifest_version: 3 },
  };
  const native = {
    extensions: {
      getAllExtensions: () => [...loaded.values()],
      loadExtension: vi.fn(async () => {
        loaded.set(extension.id, extension);
        return extension;
      }),
      removeExtension: vi.fn((id) => loaded.delete(id)),
    },
  };
  state.sessions.set("persist:plugin-web-example.browser", native);
  const host = {
    extensionOwners: new WeakSet(),
    extensionWindows: new Map(),
    extensionRuntimes: new WeakMap(),
    extensionReady: new WeakMap(),
  };
  const owner = new AbortController(),
    call = new AbortController();
  const execute = (command: any) =>
    WebPreviewService.prototype.execute.call(
      host as never,
      "example.browser",
      command,
      { sessionId: "s", runId: "r", signal: call.signal },
      owner.signal,
    );
  expect(
    await execute({ type: "extensions-load", directory: "plugin-package" }),
  ).toMatchObject(extension);
  expect(await execute({ type: "extensions-loaded" })).toEqual([extension]);
  call.abort();
  expect(loaded.size).toBe(1);
  owner.abort();
  expect(loaded.size).toBe(0);
  expect(native.extensions.removeExtension).toHaveBeenCalledWith(extension.id);
});

it("an independent frontend uses its current declared extension handler and revocable page scope", async () => {
  const owner = new AbortController();
  const nativeSession = {};
  const contents = { session: nativeSession };
  const descriptor: any = {
    id: "example.independent",
    owner: "example.extensions",
    nativeCapabilities: ["web-preview"],
    nativeHandlers: { browserExtensions: "example.extensions.manage" },
    commands: ["example.extensions.manage"],
  };
  const entry: any = {
    id: "independent-page",
    owner: descriptor.owner,
    projectId: "project",
    request: { id: descriptor.id, sessionId: "session", locale: "en" },
    parent: {},
    persistentSession: true,
    panelBinding: new PanelBinding(),
    view: { webContents: contents },
  };
  const items = [{ id: "a".repeat(32), name: "Fixture", enabled: true }];
  const sourceCommand = vi.fn(async () => items);
  const surfaces: any = Object.create(SurfaceService.prototype);
  surfaces.attachments = new Set();
  surfaces.entries = new Map([[entry.id, entry]]);
  surfaces.plugins = {
    uiList: vi.fn(() => [descriptor]),
    resourceSignal: () => owner.signal,
    publicSource: vi.fn((_owner, context) => ({ context })),
    sourceCommand,
  };
  const containers = new PageContainers(surfaces);
  const page = containers.fromLegacy(contents as never);
  const updateExtensionState = vi.fn();
  const host: any = {
    surfaces,
    extensionReady: new WeakMap(),
    updateExtensionState,
  };
  const refresh = () =>
    (WebPreviewService.prototype as any).refreshExtensions.call(host, {
      owner: page,
      view: entry.view,
    });
  await refresh();
  expect(sourceCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      context: expect.objectContaining({ sessionId: "session" }),
    }),
    descriptor.nativeHandlers.browserExtensions,
    { type: "extensions-state" },
  );
  expect(updateExtensionState).toHaveBeenCalledWith(nativeSession, items);
  const originalScope = surfaces.plugins.publicSource.mock.calls[0][1].signal;
  entry.panelBinding.suspend();
  expect(originalScope.aborted).toBe(true);
  await expect(
    surfaces.executePageNativeCommand(page, "browserExtensions", {}),
  ).rejects.toThrow("binding revoked");
  entry.panelBinding.resume();
  await surfaces.executePageNativeCommand(page, "browserExtensions", {});
  const resumedScope =
    surfaces.plugins.publicSource.mock.calls.at(-1)[1].signal;
  expect(resumedScope.aborted).toBe(false);
  entry.publicController.abort();
  expect(resumedScope.aborted).toBe(true);
  delete descriptor.nativeHandlers;
  host.extensionReady.delete(nativeSession);
  sourceCommand.mockClear();
  await refresh();
  expect(sourceCommand).not.toHaveBeenCalled();
  expect(page.nativeHandlers).toBeUndefined();
});
