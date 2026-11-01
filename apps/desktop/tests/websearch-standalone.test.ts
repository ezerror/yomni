import { ResourceLifetime } from "@anypal/plugin-host";
import { writePluginPackage } from "./fixtures/plugin-package";
import { pluginPath } from "../tools/workspace-paths.mjs";
import { it, expect } from "vitest";
import { build } from "esbuild";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pluginManifest } from "./plugin-manifest";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
const manifest = pluginManifest("websearch");
it("loads independently without Puppeteer installed and renders historical search links", async () => {
  const root = await mkdtemp(join(tmpdir(), "df-websearch-plugin-"));
  const result = await build({
    entryPoints: [pluginPath("websearch/src/index.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["puppeteer-core"],
    outfile: join(root, "dist", "index.cjs"),
    metafile: true,
  });
  expect(
    Object.keys(result.metafile.inputs).some((path) =>
      path.includes("apps/desktop"),
    ),
  ).toBe(false);
  await writePluginPackage(root, manifest);
  const source = await localPluginSource(root);
  const module = await source.load();
  try {
    const contribution = await module.activate({
      lifetime: new ResourceLifetime(),
      pluginId: manifest.id,
      storagePath: root,
      grantedPermissions: new Set(manifest.permissions),
      signal: new AbortController().signal,
    });
    expect(contribution!.tools!.map((tool) => tool.definition.id)).toEqual([
      "web_search",
      "web_fetch",
    ]);
    const ui = contribution!.ui![0]!;
    const view = await ui.render(
      {
        id: ui.id,
        sessionId: "s",
        locale: "zh-CN",
        tool: {
          name: "web_search",
          input: {},
          result: JSON.stringify({
            query: "fixture",
            engine: "bing",
            status: "ok",
            results: [
              {
                title: "Source",
                url: "https://example.com",
                snippet: "Excerpt",
                source: "example.com",
              },
            ],
          }),
        },
      },
      { sessionId: "s", runId: "r", signal: new AbortController().signal },
    );
    expect(view).toMatchObject({
      title: "fixture",
      header: false,
      data: {
        kind: "search",
        engine: "bing",
        results: [{ title: "Source", url: "https://example.com" }],
      },
      children: [],
    });
  } finally {
    await module.deactivate?.();
  }
});
