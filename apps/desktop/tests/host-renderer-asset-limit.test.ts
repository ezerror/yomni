import { expect, test } from "vitest";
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
      runtime: { available: () => true },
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
