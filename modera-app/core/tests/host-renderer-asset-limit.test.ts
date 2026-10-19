import { expect, test } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import {
  frontendAssets,
  HOST_RENDERER_ASSET_MAX_BYTES,
} from "../apps/desktop/src/main/plugins/frontend-assets";
import { parsePluginManifest } from "../packages/plugin-host/src/manifest";

test("trusted host renderer loads a module above 5 MB through the source reader and rejects above 12 MiB", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-host-assets-"));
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
      runtime: { available: () => true },
    });
    const module = " ".repeat(6 * 1024 * 1024) + "export default {};";
    await writeFile(join(root, "ui/host.js"), module);
    await expect(
      service.hostRenderer(manifest.id, "project", "main"),
    ).resolves.toBe(module);
    await writeFile(
      join(root, "ui/host.js"),
      Buffer.alloc(HOST_RENDERER_ASSET_MAX_BYTES + 1),
    );
    await expect(
      service.hostRenderer(manifest.id, "project", "main"),
    ).rejects.toThrow("asset too large");
    // An alternate source cannot bypass the second host execution boundary.
    source.readFrontend = async () => ({
      mime: "text/javascript",
      body: Buffer.alloc(HOST_RENDERER_ASSET_MAX_BYTES + 1),
    });
    await expect(
      service.hostRenderer(manifest.id, "project", "main"),
    ).rejects.toThrow("Invalid host renderer");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
