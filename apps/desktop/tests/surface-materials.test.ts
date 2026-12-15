import { expect, test, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { ServiceCallContext } from "@yomni/contracts";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { PluginService } from "../src/main/plugins/plugin-service";
import { hostIpcResult } from "../src/main/ipc/host-ipc-result";
import { materialServiceHandles } from "./fixtures/material-service-handles";

function fixture() {
  const service = Object.create(SurfaceService.prototype);
  const sender = {},
    entry = {
      id: "surface",
      owner: "plugin",
      projectId: "project",
      slot: "yomni.ui.workbench",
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
  f.plugins.frontendServiceHandle = () => {
    throw new Error("Service binding unavailable");
  };
  await expect(
    f.service.uploadMaterials(f.sender as never, []),
  ).rejects.toThrow("Update this plugin");
  expect(f.attachments.uploadMaterials).not.toHaveBeenCalled();
});

test.each(["provider-missing", "provider-disabled"] as const)(
  "material %s reports an actionable provider hint",
  async (state) => {
    const f = fixture();
    f.plugins.frontendServiceHandle = async () => {
      throw new Error("private admission detail");
    };
    f.plugins.serviceConnections = vi.fn(() => [
      {
        alias: "attachmentMaterialsRead",
        requirement: { contract: "example.materials.read", apiVersion: 1 },
        state,
        restartRequired: false,
      },
    ]);
    await expect(
      f.service.resolveMaterials(f.sender as never, ["file"]),
    ).rejects.toThrow("Enable an attachment content provider");
    expect(f.plugins.serviceConnections).toHaveBeenCalledWith(
      "plugin",
      "project",
    );
  },
);

test.each(["cancelled", "startup", "method"] as const)(
  "material admission preserves the original %s failure",
  async (failure) => {
    const f = fixture();
    const reason =
      failure === "cancelled"
        ? new DOMException("page closed", "AbortError")
        : new Error("real provider failure");
    f.plugins.serviceConnections = () => [
      {
        alias: "attachmentMaterialsRead",
        requirement: { contract: "example.materials.read", apiVersion: 1 },
        state: "provider-error",
        restartRequired: false,
      },
    ];
    if (failure === "method")
      f.attachments.resolveMaterials.mockRejectedValueOnce(reason);
    else
      f.plugins.frontendServiceHandle = async () => {
        throw reason;
      };
    await expect(
      f.service.resolveMaterials(f.sender as never, ["file"]),
    ).rejects.toBe(reason);
  },
);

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
    if (revoke === "slot") f.entry.slot = "yomni.ui.panel";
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

async function deferredMaterials() {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  const offers = {
    attachmentMaterialsRead: {
      contract: "example.materials.read",
      apiVersion: 1,
    },
    attachmentMaterialsWrite: {
      contract: "example.materials.write",
      apiVersion: 1,
    },
    attachmentContent: { contract: "example.materials.content", apiVersion: 1 },
  };
  const owner = parsePluginManifest({
    id: "example.material-reader",
    name: "Reader",
    version: "1.0.0",
    apiVersion: 1,
    main: "reader.js",
    permissions: [],
    declarations: {},
    consumes: Object.fromEntries(
      Object.entries(offers).map(([alias, offer]) => [
        alias,
        {
          ...offer,
          transport: "clone",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      ]),
    ),
  });
  const provider = parsePluginManifest({
    id: "example.material-provider",
    name: "Materials",
    version: "1.0.0",
    apiVersion: 1,
    main: "materials.js",
    permissions: [],
    declarations: {},
    provides: Object.fromEntries(
      Object.entries(offers).map(([alias, offer]) => [
        `example.material-provider.${alias}`,
        offer,
      ]),
    ),
  });
  let release!: () => void, entered!: () => void;
  const loading = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const invoke = vi.fn(
    async (_method: string, _input: unknown, _context: ServiceCallContext) => [
      { id: "file", name: "material.txt" },
    ],
  );
  const remove = vi.fn(
    async (_input: unknown, _context: ServiceCallContext) => {},
  );
  const load = vi.fn(async () => {
    entered();
    await loading;
    return {
      activate: async () => ({
        services: {
          "example.material-provider.attachmentMaterialsRead": {
            ...offers.attachmentMaterialsRead,
            methods: {
              resolve: {
                call: (input: unknown, context: ServiceCallContext) =>
                  invoke("resolve", input, context),
              },
              extract: {
                call: (input: unknown, context: ServiceCallContext) =>
                  invoke("extract", input, context),
              },
            },
          },
          "example.material-provider.attachmentMaterialsWrite": {
            ...offers.attachmentMaterialsWrite,
            methods: {
              upload: {
                call: (input: unknown, context: ServiceCallContext) =>
                  invoke("upload", input, context),
              },
            },
          },
          "example.material-provider.attachmentContent": {
            ...offers.attachmentContent,
            methods: { remove: { call: remove } },
          },
        },
      }),
    };
  });
  runtime.add({ manifest: provider, load });
  runtime.add({
    manifest: owner,
    load: async () => ({ activate: async () => {} }),
  });
  await runtime.reconcile(
    new Set([owner.id, provider.id]),
    {},
    new Set([owner.id]),
  );
  const plugins = Object.assign(Object.create(PluginService.prototype), {
    options: {},
    runtime,
    sources: new Map([[owner.id, { manifest: owner }]]),
    serviceConnections: (id: string) => runtime.serviceConnections(id),
    demand: (id: string) => runtime.demand(id),
    canReadHistory: () => true,
    uiList: () => [
      {
        id: "view",
        owner: owner.id,
        conversationView: { placement: "workbench", materials: true },
      },
    ],
  });
  const pages = ["first", "second"].map((projectId) => ({
    id: projectId,
    owner: owner.id,
    projectId,
    slot: "yomni.ui.workbench",
    request: { id: "view", sessionId: "" },
    parent: { isDestroyed: () => false, webContents: { send: vi.fn() } },
    view: { webContents: { isDestroyed: () => false, close: vi.fn() } },
    publicController: new AbortController(),
  }));
  const service = Object.assign(Object.create(SurfaceService.prototype), {
    plugins,
    entries: new Map(pages.map((page) => [page.id, page])),
    nativePanels: new Map(),
    attachments: new Set(),
  }) as SurfaceService;
  return {
    runtime,
    service,
    pages,
    owner,
    provider,
    invoke,
    remove,
    load,
    started,
    release,
  };
}

test.each(["resolve", "extract", "upload"] as const)(
  "material %s admits a dormant optional clone provider and preserves the real caller",
  async (operation) => {
    const f = await deferredMaterials();
    try {
      expect(f.runtime.available(f.provider.id)).toBe(false);
      const sender = f.pages[0]!.view.webContents as never;
      const pending =
        operation === "resolve"
          ? f.service.resolveMaterials(sender, ["file"])
          : operation === "extract"
            ? f.service.extractMaterial(sender, "file")
            : f.service.uploadMaterials(sender, [
                { name: "material.txt", bytes: new Uint8Array([65]) },
              ]);
      await f.started;
      expect(f.invoke).not.toHaveBeenCalled();
      f.release();
      await pending;
      expect(f.load).toHaveBeenCalledOnce();
      expect(f.invoke).toHaveBeenCalledOnce();
      expect(f.invoke.mock.calls[0]).toMatchObject([
        operation,
        { scope: { owner: f.owner.id, projectId: "first" } },
        { caller: f.owner.id, projectId: "first" },
      ]);
    } finally {
      f.release();
      await f.runtime.close();
    }
  },
);

test("a closed material page stops waiting without cancelling the shared provider for another page", async () => {
  const f = await deferredMaterials();
  let first: Promise<unknown> | undefined, second: Promise<unknown> | undefined;
  try {
    first = hostIpcResult(() =>
      f.service.resolveMaterials(f.pages[0]!.view.webContents as never, [
        "file",
      ]),
    );
    const cancelled = expect(first).resolves.toMatchObject({
      ok: false,
      error: { code: "CANCELLED", retryable: false },
    });
    await f.started;
    second = f.service.resolveMaterials(f.pages[1]!.view.webContents as never, [
      "file",
    ]);
    f.service.close(f.pages[0]!.parent as never, f.pages[0]!.id);
    await cancelled;
    expect(f.pages[0]!.publicController.signal.reason).toMatchObject({
      name: "AbortError",
    });
    expect(f.pages[0]!.view.webContents.close).toHaveBeenCalledOnce();
    expect(f.invoke).not.toHaveBeenCalled();
    expect(f.runtime.available(f.provider.id)).toBe(false);
    f.release();
    await expect(second).resolves.toHaveLength(1);
    expect(f.load).toHaveBeenCalledOnce();
    expect(f.invoke).toHaveBeenCalledOnce();
    expect(f.invoke.mock.calls[0]?.[2].projectId).toBe("second");
  } finally {
    f.release();
    await Promise.allSettled([first, second]);
    await f.runtime.close();
  }
});

test("page cancellation after upload retains owner authority for rollback", async () => {
  const f = await deferredMaterials();
  try {
    const reason = new Error("material page reloaded");
    f.invoke.mockImplementationOnce(async () => {
      f.pages[0]!.publicController.abort(reason);
      return [{ id: "file", name: "material.txt" }];
    });
    f.release();
    await expect(
      f.service.uploadMaterials(f.pages[0]!.view.webContents as never, []),
    ).rejects.toBe(reason);
    expect(f.remove).toHaveBeenCalledOnce();
    expect(f.remove.mock.calls[0]?.[0]).toEqual({ ids: ["file"] });
  } finally {
    f.release();
    await f.runtime.close();
  }
});
