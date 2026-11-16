import { expect, it, vi } from "vitest";
import { parsePluginManifest, PluginRuntime } from "@yomni/plugin-host";
import type { PluginContext, PluginManifest } from "@yomni/contracts/plugin";
import { SECURE_STORAGE_CONTRACT } from "@yomni/contracts/secure-storage";
import {
  ELECTRON_PLATFORM_OWNER,
  PLATFORM_OPENERS_CONTRACT,
  PLATFORM_SHELL_CONTRACT,
  electronPlatformSource,
} from "../src/main/platform/electron-platform-source";
import { IMAGE_CODEC_CONTRACT } from "@yomni/contracts/image-codec";

function consumerManifest(options: Partial<PluginManifest> = {}) {
  return parsePluginManifest({
    id: "example.platform-consumer",
    name: "Platform consumer",
    version: "1.0.0",
    apiVersion: 1,
    main: "embedded",
    permissions: ["yomni.fs.read", "yomni.process.spawn"],
    declarations: {},
    consumes: {
      shell: { ...PLATFORM_SHELL_CONTRACT, autoBind: true },
      openers: { ...PLATFORM_OPENERS_CONTRACT, autoBind: true },
    },
    ...options,
  });
}

async function fixture() {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "fixture-storage",
  );
  const shellOpen = vi.fn(async (_path: string) => "");
  const editorOpen = vi.fn(async (_path: string, _signal: AbortSignal) => {});
  const list = vi.fn((projectId?: string) => runtime.openers.list(projectId));
  const open = vi.fn((id: string, path: string, projectId?: string) =>
    runtime.openers.open(id, path, projectId),
  );
  const platform = electronPlatformSource({
    shell: { openPath: shellOpen },
    openers: { list, open },
  });
  let context!: PluginContext;
  runtime.add(platform);
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.editor",
      name: "Example editor",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.process.spawn"],
      contributions: ["openers"],
      declarations: {},
    }),
    load: async () => ({
      activate: async () => ({
        openers: [
          {
            id: "example.editor.open",
            label: "Example editor",
            available: async () => true,
            open: editorOpen,
          },
          {
            id: "example.editor.missing",
            label: "Missing editor",
            available: async () => false,
            open: editorOpen,
          },
        ],
      }),
    }),
  });
  runtime.add({
    manifest: consumerManifest(),
    load: async () => ({
      activate: async (activation) => {
        context = activation;
      },
    }),
  });
  await runtime.reconcile(
    new Set([
      ELECTRON_PLATFORM_OWNER,
      "example.editor",
      "example.platform-consumer",
    ]),
  );
  expect(runtime.list().every((entry) => entry.state === "active")).toBe(true);
  return { runtime, context, platform, shellOpen, editorOpen, list, open };
}

it("decodes supplied bytes through a clone service and requires the existing read grant", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  const inspect = vi.fn((bytes: Uint8Array) => {
    bytes[0] = 99;
    return { empty: false, width: 2, height: 3 };
  });
  runtime.add(
    electronPlatformSource({
      shell: { openPath: async () => "" },
      openers: { list: async () => [], open: async () => false },
      images: { inspect },
    }),
  );
  let context!: PluginContext;
  runtime.add({
    manifest: consumerManifest({
      consumes: { images: { ...IMAGE_CODEC_CONTRACT, autoBind: true } },
    }),
    load: async () => ({
      activate: async (host) => {
        context = host;
      },
    }),
  });
  const denied = vi.fn();
  runtime.add({
    manifest: consumerManifest({
      id: "example.denied",
      permissions: [],
      consumes: { images: { ...IMAGE_CODEC_CONTRACT, autoBind: true } },
    }),
    load: async () => ({ activate: denied }),
  });
  try {
    await runtime.reconcile(
      new Set([
        ELECTRON_PLATFORM_OWNER,
        "example.platform-consumer",
        "example.denied",
      ]),
    );
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await context.services!.images!.call("inspect", { bytes })).toEqual({
      empty: false,
      width: 2,
      height: 3,
    });
    expect(bytes[0]).toBe(1);
    expect(denied).not.toHaveBeenCalled();
    await expect(
      context.services!.images!.call("inspect", { path: "/not-a-byte-port" }),
    ).rejects.toThrow();
    expect(inspect).toHaveBeenCalledOnce();
  } finally {
    await runtime.close();
  }
});

it("opens caller-selected paths and lists registered applications through ordinary service handles", async () => {
  const f = await fixture();
  try {
    const shell = f.context.services!.shell!;
    const openers = f.context.services!.openers!;
    const path = "D:/files/a document.txt";
    await expect(shell.call("openPath", { path })).resolves.toBe("");
    expect(f.shellOpen).toHaveBeenCalledWith(path);
    f.shellOpen.mockResolvedValueOnce(
      "No application is associated with this file",
    );
    await expect(shell.call("openPath", { path })).resolves.toBe(
      "No application is associated with this file",
    );
    await expect(
      openers.call("list", {}, { projectId: "scope-a" }),
    ).resolves.toEqual([
      { id: "example.editor.open", label: "Example editor" },
    ]);
    expect(f.list).toHaveBeenCalledWith("scope-a");
    await expect(
      openers.call(
        "open",
        { id: "example.editor.open", path },
        { projectId: "scope-a" },
      ),
    ).resolves.toBe(true);
    expect(f.open).toHaveBeenCalledWith("example.editor.open", path, "scope-a");
    expect(f.editorOpen).toHaveBeenCalledWith(path, expect.any(AbortSignal));
    await expect(
      openers.call("open", { id: "unknown.application", path }),
    ).resolves.toBe(false);
    expect(f.open).toHaveBeenLastCalledWith(
      "unknown.application",
      path,
      undefined,
    );
    expect(f.editorOpen).toHaveBeenCalledOnce();
  } finally {
    await f.runtime.close();
  }
});

it("rejects malformed requests and scope fields in payloads before invoking native ports", async () => {
  const f = await fixture();
  try {
    const shell = f.context.services!.shell!;
    const openers = f.context.services!.openers!;
    await expect(shell.call("openPath", { path: "" })).rejects.toThrow();
    await expect(
      shell.call("openPath", { path: "D:/one", projectId: "forged" }),
    ).rejects.toThrow();
    await expect(
      openers.call("list", { projectId: "forged" }),
    ).rejects.toThrow();
    await expect(
      openers.call("open", {
        id: "example.editor.open",
        path: "D:/one",
        projectId: "forged",
      }),
    ).rejects.toThrow();
    expect(f.shellOpen).not.toHaveBeenCalled();
    expect(f.list).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  } finally {
    await f.runtime.close();
  }
});

it("uses manifest permissions for access and leaves a headless optional consumer independent of Electron", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "fixture-storage",
  );
  const openPath = vi.fn(async () => "");
  const contexts: PluginContext[] = [];
  const manifest = consumerManifest({
    permissions: [],
    consumes: {
      shell: { ...PLATFORM_SHELL_CONTRACT, autoBind: true, optional: true },
      openers: { ...PLATFORM_OPENERS_CONTRACT, autoBind: true, optional: true },
    },
  });
  runtime.add({
    manifest,
    load: async () => ({
      activate: async (context) => {
        contexts.push(context);
      },
    }),
  });
  await runtime.reconcile(new Set([manifest.id]));
  expect(runtime.available(manifest.id)).toBe(true);
  expect(contexts[0]!.services).toBeUndefined();
  runtime.add(
    electronPlatformSource({
      shell: { openPath },
      openers: { list: async () => [], open: async () => false },
    }),
  );
  await runtime.close();
  await runtime.reconcile(new Set([manifest.id, ELECTRON_PLATFORM_OWNER]));
  expect(runtime.available(manifest.id)).toBe(true);
  expect(contexts[1]!.services).toBeUndefined();
  expect(openPath).not.toHaveBeenCalled();
  await runtime.close();
});

it("revokes existing consumer handles when the composed platform source is removed", async () => {
  const f = await fixture();
  const shell = f.context.services!.shell!;
  await f.runtime.remove(ELECTRON_PLATFORM_OWNER);
  await expect(shell.call("openPath", { path: "D:/late" })).rejects.toThrow(
    /unavailable|disabled/i,
  );
  expect(f.shellOpen).not.toHaveBeenCalled();
  expect(f.runtime.available("example.editor")).toBe(true);
  expect(f.runtime.available("example.platform-consumer")).toBe(false);
  await f.runtime.close();
});

it("declares every operation with English copy and Chinese access metadata", () => {
  const platform = electronPlatformSource({
    shell: { openPath: async () => "" },
    openers: { list: async () => [], open: async () => false },
  });
  expect(() => parsePluginManifest(platform.manifest)).not.toThrow();
  expect(platform.manifest.permissions).toEqual([
    "yomni.process.spawn",
    "yomni.fs.read",
    "yomni.storage.read",
    "yomni.storage.write",
  ]);
  const access = platform.manifest.declarations!.provides!.access!;
  expect(access.map((entry) => entry.target)).toEqual([
    {
      kind: "service-method",
      contract: "yomni.platform.window-delivery",
      operation: "deliver",
    },
    {
      kind: "service-method",
      contract: "yomni.platform.application",
      operation: "info",
    },
    {
      kind: "service-method",
      contract: "yomni.platform.application",
      operation: "quit",
    },
    {
      kind: "service-method",
      contract: "yomni.platform.image-codec",
      operation: "inspect",
    },
    {
      kind: "service-method",
      contract: "yomni.platform.image-codec",
      operation: "transform",
    },
    ...["status", "encrypt", "decrypt"].map((operation) => ({
      kind: "service-method",
      contract: SECURE_STORAGE_CONTRACT.contract,
      operation,
    })),
    {
      kind: "service-method",
      contract: "yomni.platform.shell",
      operation: "openExternal",
    },
    {
      kind: "service-method",
      contract: "yomni.platform.shell",
      operation: "openPath",
    },
    {
      kind: "service-method",
      contract: "yomni.openers.registry",
      operation: "list",
    },
    {
      kind: "service-method",
      contract: "yomni.openers.registry",
      operation: "open",
    },
  ]);
  for (const entry of access) {
    expect(entry.title).toMatch(/[A-Za-z]/);
    expect(entry.description).toMatch(/[A-Za-z]/);
    expect(entry.locales?.zh?.title).toMatch(/[\u4e00-\u9fff]/);
    expect(entry.locales?.zh?.description).toMatch(/[\u4e00-\u9fff]/);
  }
});

it("uses OS encryption only and rejects secret operations when that port is unavailable", async () => {
  let available = true;
  const encrypt = vi.fn(async (_value: string) => "os-ciphertext");
  const decrypt = vi.fn(async (_value: string) => "saved-value");
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "fixture-storage",
  );
  runtime.add(
    electronPlatformSource({
      shell: { openPath: async () => "" },
      openers: { list: async () => [], open: async () => false },
      secureStorage: { available: () => available, encrypt, decrypt },
    }),
  );
  let context!: PluginContext;
  const manifest = consumerManifest({
    permissions: ["yomni.storage.read", "yomni.storage.write"],
    consumes: { secure: { ...SECURE_STORAGE_CONTRACT, autoBind: true } },
  });
  runtime.add({
    manifest,
    load: async () => ({
      activate: async (value) => {
        context = value;
      },
    }),
  });
  await runtime.reconcile(new Set([manifest.id, ELECTRON_PLATFORM_OWNER]));
  const secure = context.services!.secure!;
  await expect(secure.call("status", {})).resolves.toEqual({ available: true });
  await expect(
    secure.call("encrypt", { value: "saved-value" }),
  ).resolves.toEqual({ ciphertext: "os-ciphertext" });
  await expect(
    secure.call("decrypt", { ciphertext: "os-ciphertext" }),
  ).resolves.toEqual({ value: "saved-value" });
  expect(encrypt).toHaveBeenCalledWith("saved-value");
  expect(decrypt).toHaveBeenCalledWith("os-ciphertext");
  available = false;
  await expect(secure.call("status", {})).resolves.toEqual({
    available: false,
  });
  await expect(secure.call("encrypt", { value: "secret" })).rejects.toThrow(
    "secure storage unavailable",
  );
  await expect(
    secure.call("decrypt", { ciphertext: "secret" }),
  ).rejects.toThrow("secure storage unavailable");
  expect(encrypt).toHaveBeenCalledTimes(1);
  expect(decrypt).toHaveBeenCalledTimes(1);
  await runtime.close();
  await expect(
    secure.call("decrypt", { ciphertext: "os-ciphertext" }),
  ).rejects.toThrow(/unavailable|disabled/i);
});
