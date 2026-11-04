import { expect, test, vi } from "vitest";
import { EventEmitter } from "node:events";
import { cancellable } from "@anypal/plugin-host";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { materialServiceHandles } from "./fixtures/material-service-handles";

function fixture() {
  const service = Object.create(SurfaceService.prototype);
  const parent = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: vi.fn(() => false),
    webContents: new EventEmitter(),
  });
  const input = {
    id: "view",
    projectId: "project",
    locale: "en",
    files: [{ name: "source.txt", bytes: new Uint8Array([65]) }],
  };
  const descriptor = {
    id: "view",
    owner: "plugin",
    conversationView: {
      placement: "workbench",
      materials: true,
      materialDropAction: "material.add",
    },
  };
  const attachments = {
    uploadMaterials: vi.fn(async () => [{ id: "file", name: "source.txt" }]),
    remove: vi.fn(async () => {}),
  };
  const plugins = {
    ...materialServiceHandles(attachments),
    uiList: vi.fn(() => [descriptor]),
    canReadHistory: vi.fn(() => true),
  };
  const requestUi = vi.fn(async (_input: unknown) => ({
    title: "Canvas",
    conversationView: { workspaceKey: "canvas", hasContent: false },
    children: [],
  }));
  Object.assign(service, {
    materialDrops: new Set(),
    plugins,
    attachmentFiles: attachments,
    requestUi,
    validateProject: vi.fn(),
  });
  return {
    service,
    parent,
    input,
    descriptor,
    plugins,
    attachments,
    requestUi,
  };
}

test("empty host workbench imports into the captured workspace using the registered owner and action", async () => {
  const f = fixture();
  await f.service.importMaterials(f.parent as never, f.input);
  expect(f.attachments.uploadMaterials).toHaveBeenCalledWith(
    { owner: "plugin", projectId: "project" },
    f.input.files,
  );
  expect(f.requestUi.mock.calls[1]![0]).toEqual({
    id: "view",
    projectId: "project",
    sessionId: "",
    locale: "en",
    action: {
      id: "material.add",
      value: JSON.stringify({
        canvasId: "canvas",
        attachmentIds: ["file"],
        x: 0,
        y: 0,
      }),
    },
  });
  expect((f.service as any).materialDrops.size).toBe(0);
});

test("missing capability, closed parent, and unavailable workspace never upload", async () => {
  for (const reason of [
    "permission",
    "capability",
    "parent",
    "workspace",
  ] as const) {
    const f = fixture();
    if (reason === "permission")
      f.plugins.canReadHistory.mockReturnValue(false);
    if (reason === "capability")
      f.descriptor.conversationView.materialDropAction = "";
    if (reason === "parent") f.parent.isDestroyed.mockReturnValue(true);
    if (reason === "workspace")
      f.requestUi.mockImplementationOnce(async () => ({
        title: "Canvas",
        conversationView: { workspaceKey: "", hasContent: false },
        children: [],
      }));
    await expect(
      f.service.importMaterials(f.parent as never, f.input),
    ).rejects.toThrow("unavailable");
    expect(f.attachments.uploadMaterials).not.toHaveBeenCalled();
  }
});

test("pre-handoff revocation rolls back, but failed action replies do not delete committed material sources", async () => {
  const f = fixture();
  f.attachments.uploadMaterials.mockImplementationOnce(async () => {
    f.plugins.canReadHistory.mockReturnValue(false);
    return [{ id: "file", name: "source.txt" }];
  });
  await expect(
    f.service.importMaterials(f.parent as never, f.input),
  ).rejects.toThrow("unavailable");
  expect(f.attachments.remove).toHaveBeenCalledWith(["file"]);
  const g = fixture();
  g.requestUi
    .mockImplementationOnce(async () => ({
      title: "Canvas",
      conversationView: { workspaceKey: "canvas", hasContent: false },
      children: [],
    }))
    .mockRejectedValueOnce(new Error("Reply lost after commit"));
  await expect(
    g.service.importMaterials(g.parent as never, g.input),
  ).rejects.toThrow("Reply lost");
  expect(g.attachments.remove).not.toHaveBeenCalled();
});

test("a pending host material import rejects overlap and releases its reservation", async () => {
  const f = fixture();
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  f.requestUi.mockImplementationOnce(async () => {
    await wait;
    return {
      title: "Canvas",
      conversationView: { workspaceKey: "canvas", hasContent: false },
      children: [],
    };
  });
  const first = f.service.importMaterials(f.parent as never, f.input);
  await expect(
    f.service.importMaterials(f.parent as never, f.input),
  ).rejects.toThrow("pending");
  finish();
  await first;
  expect((f.service as any).materialDrops.size).toBe(0);
});

test("closing the host cancels pending material admission and removes its listeners", async () => {
  const f = fixture();
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.plugins.frontendServiceHandle = async (_owner, _alias, scope) => {
    entered();
    return cancellable(new Promise(() => {}), scope!.signal!);
  };
  const pending = f.service.importMaterials(f.parent as never, f.input);
  const rejected = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await started;
  f.parent.emit("closed");
  await rejected;
  expect(f.attachments.uploadMaterials).not.toHaveBeenCalled();
  expect(f.requestUi).toHaveBeenCalledTimes(1);
  expect((f.service as any).materialDrops.size).toBe(0);
  expect(f.parent.listenerCount("closed")).toBe(0);
  expect(f.parent.webContents.listenerCount("did-start-navigation")).toBe(0);
  expect(f.parent.webContents.listenerCount("render-process-gone")).toBe(0);
});
