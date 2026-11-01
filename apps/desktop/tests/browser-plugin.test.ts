import { ResourceLifetime } from "@anypal/plugin-host";
import { writePluginPackage } from "./fixtures/plugin-package";
import { pluginPath } from "../tools/workspace-paths.mjs";
import { it, expect } from "vitest";
import { build } from "esbuild";
import { mkdir, mkdtemp, writeFile, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pluginManifest } from "./plugin-manifest";
const manifest = pluginManifest("browser");
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
it("browser packages independently with its own frontend assets and no host imports", async () => {
  const root = await mkdtemp(join(tmpdir(), "df-browser-plugin-"));
  try {
    // Mirror the real layout: the entry lives in dist/, the frontend in ui/.
    await mkdir(join(root, "dist"), { recursive: true });
    const result = await build({
      entryPoints: [pluginPath("browser/src/index.ts")],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: join(root, "dist", "index.cjs"),
      metafile: true,
    });
    expect(
      Object.keys(result.metafile.inputs).some((path) =>
        path.includes("apps/desktop"),
      ),
    ).toBe(false);
    await writePluginPackage(root, manifest);
    // Frontend sources live in ui/; the host serves them from the declared
    // root under dist/, exactly as the build tool arranges it.
    await cp(pluginPath("browser/ui"), join(root, "dist", "ui"), {
      recursive: true,
      filter: (source) => !source.endsWith(".tsx"),
    });
    await build({
      entryPoints: [pluginPath("browser/ui/settings.tsx")],
      bundle: true,
      platform: "browser",
      format: "iife",
      minify: true,
      loader: {
        ".ttf": "file",
        ".woff2": "file",
        ".woff": "file",
        ".otf": "file",
      },
      outfile: join(root, "dist/ui/settings.js"),
    });
    const source = await localPluginSource(root);
    const module = await source.load();
    const contribution = await module.activate({
      lifetime: new ResourceLifetime(),
      pluginId: manifest.id,
      storagePath: root,
      grantedPermissions: new Set(manifest.permissions),
      signal: new AbortController().signal,
    });
    const ui = contribution!.ui![0]!;
    expect(contribution!.tools).toHaveLength(18);
    expect(
      (await source.readFrontend!("settings", "settings.js")).body.length,
    ).toBeGreaterThan(1000);
    expect(ui.nativeCapabilities).toEqual(["web-preview"]);
    const context = {
      sessionId: "s",
      projectId: "p",
      runId: "r",
      signal: new AbortController().signal,
    };
    expect(
      await ui.render(
        {
          id: ui.id,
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
      ui.render(
        { id: ui.id, sessionId: "s", locale: "en", resource: "file:///secret" },
        context,
      ),
    ).rejects.toThrow();
    expect((await source.readFrontend!("settings", "settings.html")).mime).toBe(
      "text/html",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
