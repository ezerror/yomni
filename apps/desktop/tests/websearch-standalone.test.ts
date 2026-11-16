import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { ResourceLifetime } from "@yomni/plugin-host";
import { writePluginPackage } from "./fixtures/plugin-package";
import { pluginPath } from "../tools/workspace-paths.mjs";
import { it, expect } from "vitest";
import { build } from "esbuild";
import { mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve, relative, isAbsolute } from "node:path";
import { pluginManifest } from "./plugin-manifest";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
const manifest = pluginManifest("websearch");
it("loads independently without Puppeteer installed and publishes the packaged search-result renderer", async () => {
  // The test runner redirects TEMP into the checkout. An independence fixture
  // must live outside it so Node cannot resolve the host's dependencies.
  const temporary =
    process.platform === "win32" && process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, "Temp")
      : tmpdir();
  const root = await mkdtemp(join(temporary, "yomni-websearch-plugin-"));
  const result = await build({
    entryPoints: [pluginPath("websearch/dist/index.cjs")],
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["puppeteer-core"],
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
  expect(() =>
    createRequire(join(root, "package.json")).resolve("puppeteer-core"),
  ).toThrow();
  await cp(
    join(pluginPath("", "websearch"), "dist/ui"),
    join(root, "dist/ui"),
    { recursive: true },
  );
  const source = await localPluginSource(root);
  const module = await source.load();
  const lifetime = new ResourceLifetime();
  try {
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
    const contribution = provider.contributions;
    expect(
      (
        await provider.catalog({
          sessionId: "s",
          runId: "r",
          signal: new AbortController().signal,
        })
      ).definitions.map((tool) => tool.id),
    ).toEqual(manifest.tools!.map((tool) => tool.id));
    expect(contribution.slotContributions).toEqual(
      manifest.declarations!.consumes!.slots,
    );
    const result = contribution.slotContributions!.find(
      (item) =>
        Array.isArray(item.content.toolNames) &&
        (item.content.toolNames as string[]).includes("web_search"),
    )!;
    expect(result).toBeTruthy();
    const name = (result.content.component as { module: string }).module;
    const asset = await source.readFrontend!(
      name,
      manifest.hostRenderers![name]!.entry,
    );
    expect(asset.mime).toBe("text/javascript");
    expect(asset.body.byteLength).toBeGreaterThan(0);
  } finally {
    await lifetime.dispose();
    await module.deactivate?.();
    await rm(root, { recursive: true, force: true });
  }
});
