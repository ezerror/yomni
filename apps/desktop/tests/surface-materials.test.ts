import { expect, test, vi } from "vitest";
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
  const sender = {},
    entry = {
      id: "surface",
      owner: "plugin",
      projectId: "project",
      slot: "pal.ui.workbench",
      request: { id: "view", sessionId: "" },
      view: { webContents: sender },
      calls: 0,
      lastCall: 0,
    };
  const descriptor = {
    id: "view",
    owner: "plugin",
    conversationView: { placement: "workbench", materials: true },
  };
  const attachments = {
    uploadMaterials: vi.fn(async () => [{ id: "file", name: "material.txt" }]),
    resolveMaterials: vi.fn(async () => [{ id: "file", name: "material.txt" }]),
    extractMaterial: vi.fn(async () => ({ text: "native material" })),
    remove: vi.fn(async () => {}),
  };
  const plugins = {
    ...materialServiceHandles(attachments),
    canReadHistory: vi.fn(() => true),
    uiList: vi.fn(() => [descriptor]),
  };
  Object.assign(service, {
    entries: new Map([[entry.id, entry]]),
    plugins,
    attachmentFiles: attachments,
  });
  return { service, sender, entry, descriptor, attachments, plugins };
}

test("independent material operations derive project and owner from the registered surface", async () => {
  const f = fixture(),
    scope = { owner: "plugin", projectId: "project" },
    files = [{ name: "material.txt", bytes: new Uint8Array([65]) }];
  expect(
    await f.service.uploadMaterials(f.sender as never, files),
  ).toHaveLength(1);
  expect(f.attachments.uploadMaterials).toHaveBeenCalledWith(scope, files);
  await f.service.resolveMaterials(f.sender as never, ["file"]);
  expect(f.attachments.resolveMaterials).toHaveBeenCalledWith(scope, ["file"]);
  await f.service.extractMaterial(f.sender as never, "file");
  expect(f.attachments.extractMaterial).toHaveBeenCalledWith(scope, "file");
});

test("material delivery requires the actual caller's declared service aliases", async () => {
  const f = fixture();
  f.plugins.cloneServiceHandle = () => {
    throw new Error("Service binding unavailable");
  };
  await expect(
    f.service.uploadMaterials(f.sender as never, []),
  ).rejects.toThrow("update this plugin");
  expect(f.attachments.uploadMaterials).not.toHaveBeenCalled();
});

test("unregistered guests, missing grants and non-conversation workbenches cannot upload materials", async () => {
  for (const revoke of [
    "sender",
    "permission",
    "placement",
    "slot",
    "storage",
    "owner",
  ] as const) {
    const f = fixture();
    if (revoke === "permission")
      f.plugins.canReadHistory.mockReturnValue(false);
    if (revoke === "placement")
      f.descriptor.conversationView.placement = "inline";
    if (revoke === "slot") f.entry.slot = "pal.ui.panel";
    if (revoke === "storage") f.descriptor.conversationView.materials = false;
    if (revoke === "owner") f.descriptor.owner = "foreign";
    await expect(
      f.service.uploadMaterials(
        (revoke === "sender" ? {} : f.sender) as never,
        [],
      ),
    ).rejects.toThrow("unavailable");
    expect(f.attachments.uploadMaterials).not.toHaveBeenCalled();
  }
});

test("revoked or replaced material surfaces release no output and roll back fresh uploads", async () => {
  for (const reason of ["closed", "permission", "descriptor"] as const) {
    for (const operation of ["upload", "resolve", "extract"] as const) {
      const f = fixture();
      const revoke = () => {
        if (reason === "closed") (f.service as any).entries.clear();
        if (reason === "permission")
          f.plugins.canReadHistory.mockReturnValue(false);
        if (reason === "descriptor")
          f.descriptor.conversationView.materials = false;
      };
      if (operation === "upload")
        f.attachments.uploadMaterials.mockImplementationOnce(async () => {
          revoke();
          return [{ id: "file", name: "material.txt" }];
        });
      if (operation === "resolve")
        f.attachments.resolveMaterials.mockImplementationOnce(async () => {
          revoke();
          return [{ id: "file", name: "material.txt" }];
        });
      if (operation === "extract")
        f.attachments.extractMaterial.mockImplementationOnce(async () => {
          revoke();
          return { text: "must not escape" };
        });
      const request =
        operation === "upload"
          ? f.service.uploadMaterials(f.sender as never, [])
          : operation === "resolve"
            ? f.service.resolveMaterials(f.sender as never, ["file"])
            : f.service.extractMaterial(f.sender as never, "file");
      await expect(request).rejects.toThrow("unavailable");
      expect(f.entry).toMatchObject({ queuedRequests: 0 });
      if (operation === "upload")
        expect(f.attachments.remove).toHaveBeenCalledWith(["file"]);
      else expect(f.attachments.remove).not.toHaveBeenCalled();
    }
  }
});
