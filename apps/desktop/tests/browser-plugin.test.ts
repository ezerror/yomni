import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { ResourceLifetime } from "@yomni/plugin-host";
import { writePluginPackage } from "./fixtures/plugin-package";
import { pluginPath } from "../tools/workspace-paths.mjs";
import { it, expect } from "vitest";
import { build } from "esbuild";
import { mkdir, mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { pluginManifest } from "./plugin-manifest";
const manifest = pluginManifest("browser");
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
it("browser packages independently with its own frontend assets and no host imports", async () => {
  const root = await mkdtemp(join(tmpdir(), "df-browser-plugin-"));
  const lifetime = new ResourceLifetime();
  try {
    // Mirror the real layout: the entry lives in dist/, the frontend in ui/.
    await mkdir(join(root, "dist"), { recursive: true });
    const result = await build({
      entryPoints: [pluginPath("browser/dist/index.cjs")],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: join(root, "dist", "index.cjs"),
      metafile: true,
    });
    expect(
      Object.keys(result.metafile.inputs).some((path) => {
        const inside = relative(resolve("src"), resolve(path));
        return (
          !isAbsolute(inside) &&
          inside !== ".." &&
          !inside.startsWith(".." + (process.platform === "win32" ? "\\" : "/"))
        );
      }),
    ).toBe(false);
    await writePluginPackage(root, manifest);
    await cp(pluginPath("browser/dist/ui"), join(root, "dist/ui"), {
      recursive: true,
    });
    const source = await localPluginSource(root);
    const module = await source.load();
    const provider = await toolProviderFixture(
      module.activate,
      {
        lifetime,
        pluginId: manifest.id,
        storagePath: root,
        grantedPermissions: new Set(manifest.permissions),
        signal: new AbortController().signal,
      },
      manifest,
    );
    const renderer = provider.contributions?.renderers?.find(
      (item) => item.id === "yomni.browser.preview",
    );
    if (!renderer) throw new Error("Browser preview renderer is missing");
    expect(manifest.declarations?.consumes?.slots).toContainEqual(
      expect.objectContaining({
        id: renderer.id,
        target: { slot: "yomni.app-conversations.panels", version: 1 },
      }),
    );
    const definitions = (
      await provider.catalog({
        sessionId: "s",
        runId: "r",
        signal: lifetime.signal,
      })
    ).definitions;
    expect(definitions).toHaveLength(18);
    expect(definitions.map((tool) => tool.id)).toEqual(
      manifest.tools!.map((tool) => tool.id),
    );
    expect(
      (await source.readFrontend!("settings", "settings.js")).body.length,
    ).toBeGreaterThan(1000);
    expect(renderer.nativeCapabilities).toEqual(["web-preview"]);
    const context = {
      sessionId: "s",
      projectId: "p",
      runId: "r",
      signal: new AbortController().signal,
    };
    expect(
      await renderer.render(
        {
          id: renderer.id,
          sessionId: "s",
          locale: "zh-CN",
          resource: "https://example.com/a",
        },
        context,
      ),
    ).toMatchObject({
      title: "example.com",
      data: { url: "https://example.com/a" },
    });
    await expect(
      renderer.render(
        {
          id: renderer.id,
          sessionId: "s",
          locale: "en",
          resource: "file:///secret",
        },
        context,
      ),
    ).rejects.toThrow();
    expect((await source.readFrontend!("settings", "settings.html")).mime).toBe(
      "text/html",
    );
  } finally {
    await lifetime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
