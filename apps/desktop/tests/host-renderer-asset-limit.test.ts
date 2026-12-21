import { expect, test, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginService } from "../src/main/plugins/plugin-service";
import { frontendAssets } from "../src/main/plugins/frontend-assets";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";

test("trusted host renderer loads complete modules beyond the former asset caps", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-host-assets-"));
  try {
    await mkdir(join(root, "ui"));
    const manifest = parsePluginManifest({
      apiVersion: 1,
      id: "example.renderer",
      name: "Renderer",
      version: "1",
      main: "index.cjs",
      permissions: [],
      hostRenderers: { main: { root: "ui", entry: "host.js" } },
    });
    const source = { manifest, readFrontend: frontendAssets(root, manifest) };
    const service = Object.create(PluginService.prototype) as PluginService;
    Object.assign(service, {
      sources: new Map([[manifest.id, source]]),
      trustedBundled: new Set([manifest.id]),
      origins: new Map([[manifest.id, "bundled"]]),
      development: new Map(),
      prefs: {},
      options: {},
      runtime: {
        available: () => true,
        presentationSignal: () => new AbortController().signal,
      },
    });
    const module = " ".repeat(13 * 1024 * 1024) + "export default {};";
    await writeFile(join(root, "ui/host.js"), module);
    await expect(
      service.hostRenderer(manifest.id, "project", "main"),
    ).resolves.toBe(module);
    // Alternate source implementations follow the same MIME contract without a second size cap.
    source.readFrontend = async () => ({
      mime: "text/javascript",
      body: Buffer.from(module),
    });
    await expect(
      service.hostRenderer(manifest.id, "project", "main"),
    ).resolves.toBe(module);
    source.readFrontend = async () => ({
      mime: "text/html",
      body: Buffer.from(module),
    });
    await expect(
      service.hostRenderer(manifest.id, "project", "main"),
    ).rejects.toThrow("Invalid host renderer");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reads only a declared early component and withdraws a pending asset after its grant changes", async () => {
  const owner = "example.presentation";
  const asset = {
    body: Buffer.from("export default {};"),
    mime: "text/javascript",
  };
  const readFrontend = vi.fn(async () => asset);
  const source = {
    manifest: {
      id: owner,
      declarativeUi: true,
      hostRenderers: {
        main: { root: "ui", entry: "main.js" },
        settings: { root: "settings", entry: "settings.js" },
      },
      declarations: {
        consumes: {
          slots: [
            { content: { component: { module: "main", export: "default" } } },
          ],
        },
      },
    },
    readFrontend,
  };
  const presentation = new AbortController();
  let granted = true;
  const service = Object.assign(Object.create(PluginService.prototype), {
    sources: new Map([[owner, source]]),
    isGranted: () => granted,
    runtime: {
      available: () => false,
      presentationAvailable: () => true,
      presentationSignal: () => presentation.signal,
    },
  }) as PluginService;
  await expect(service.hostRenderer(owner, "", "settings")).rejects.toThrow();
  expect(readFrontend).not.toHaveBeenCalled();
  await expect(service.hostRenderer(owner, "", "main")).resolves.toBe(
    "export default {};",
  );
  let release!: () => void;
  readFrontend.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(asset);
      }),
  );
  const reading = service.hostRendererAsset(owner, "", "main", "shared.js");
  granted = false;
  release();
  await expect(reading).rejects.toThrow("Host renderer unavailable");
  await expect(
    service.hostRendererAsset(owner, "", "main", "shared.js"),
  ).rejects.toThrow();
  expect(readFrontend).toHaveBeenCalledTimes(2);
});

test("overlapping module reads retain independent grant checks, project and lifetime boundaries", async () => {
  const owner = "example.module";
  const asset = { mime: "text/javascript", body: new TextEncoder().encode("export default 1;") };
  let release!: () => void;
  const readFrontend = vi.fn(async () => asset);
  const source = {
    manifest: { id: owner, hostRenderers: { main: { entry: "main.js" } } },
    readFrontend,
  };
  let granted = true;
  let presentation = new AbortController();
  const service = Object.assign(Object.create(PluginService.prototype), {
    sources: new Map([[owner, source]]),
    runtime: { available: () => true, presentationSignal: () => presentation.signal },
    isGranted: () => granted,
  }) as PluginService;
  const read = (project = "project") => service.hostRenderer(owner, project, "main");
  readFrontend.mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve(asset);
  }));
  const first = read();
  const second = service.hostRenderer(owner, "project", "main", "validate");
  expect(readFrontend).toHaveBeenCalledTimes(1);
  await expect(read("other")).resolves.toBe("export default 1;");
  expect(readFrontend).toHaveBeenCalledTimes(2);
  granted = false;
  await expect(read()).rejects.toThrow();
  release();
  for (const result of await Promise.allSettled([first, second]))
    expect(result.status).toBe("rejected");
  granted = true;
  readFrontend.mockRejectedValueOnce(new Error("read failed"));
  await expect(read()).rejects.toThrow("read failed");
  await expect(read()).resolves.toBe("export default 1;");

  readFrontend.mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve(asset);
  }));
  const stale = read();
  presentation.abort();
  presentation = new AbortController();
  await expect(stale).rejects.toThrow();
  await expect(read()).resolves.toBe("export default 1;");
  release();
  expect(readFrontend).toHaveBeenCalledTimes(6);
  await expect(service.hostRenderer(owner, "project", "main", "validate")).resolves.toBe("");
  readFrontend.mockResolvedValueOnce({ ...asset, mime: "text/plain" });
  await expect(service.hostRenderer(owner, "project", "main", "validate")).rejects.toThrow("Invalid host renderer");
});

test("locked renderer code is reusable across projects, never across revoked grants or generations", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-host-code-"));
  try {
    const owner = "example.renderer";
    const asset = (n: number) => ({
      body: Buffer.from("export default " + n + ";"),
      mime: "text/javascript",
    });
    const readFrontend = vi.fn(async () => asset(1));
    const source = {
      trustedBundled: true,
      manifest: { id: owner, hostRenderers: { main: { entry: "main.js" } } },
      readFrontend,
    };
    const service = new PluginService(join(root, "plugins.json"), root);
    let presentation = new AbortController();
    let granted = true;
    Object.assign(service, {
      origins: new Map([[owner, "bundled"]]),
      sources: new Map([[owner, source]]),
      isGranted: () => granted,
      runtime: { available: () => true, presentationSignal: () => presentation.signal },
    });
    await service.hostRenderer(owner, "A", "main", "validate");
    await expect(service.hostRenderer(owner, "B", "main")).resolves.toBe("export default 1;");
    expect(readFrontend).toHaveBeenCalledTimes(1);
    const pending = service.hostRenderer(owner, "B", "main");
    granted = false;
    await expect(pending).rejects.toThrow();
    await expect(service.hostRenderer(owner, "B", "main")).rejects.toThrow();
    granted = true;
    presentation.abort();
    presentation = new AbortController();
    readFrontend.mockResolvedValueOnce(asset(2));
    await expect(service.hostRenderer(owner, "A", "main")).resolves.toBe("export default 2;");
    expect(readFrontend).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
