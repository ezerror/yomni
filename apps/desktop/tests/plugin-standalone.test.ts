import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { ResourceLifetime } from "@yomni/plugin-host";
import { writePluginPackage } from "./fixtures/plugin-package";
import { activateCommandPlugin } from "./command-plugin-fixture";
import { pluginPath, pluginSourcePath } from "../tools/workspace-paths.mjs";
import { build } from "esbuild";
import { mkdtemp, writeFile, rm, realpath, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { pluginManifest } from "./plugin-manifest";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";

import { PluginRuntime } from "@yomni/plugin-host";
const manifest = pluginManifest("filesystem");

it("passes package resources through the runtime to an independently loaded worker plugin", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-worker-plugin-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => join(root, "storage"),
  );
  try {
    await writePluginPackage(root, {
      apiVersion: 1,
      id: "example.worker",
      name: "Worker",
      version: "1.0.0",
      main: "index.cjs",
      permissions: [],
      declarations: {},
    });
    await writeFile(
      join(root, "backend.cjs"),
      'require("node:worker_threads").parentPort.postMessage("resource loaded")',
    );
    await writeFile(
      join(root, "index.cjs"),
      `
      const { Worker } = require("node:worker_threads");
      const { join } = require("node:path");
      exports.activate = async host => {
        const worker = new Worker(join(host.resourcePath, "backend.cjs"));
        const result = await new Promise((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); });
        await worker.terminate();
        if (result !== "resource loaded") throw new Error("Missing worker result");
        return {};
      };
    `,
    );
    runtime.add(await localPluginSource(root));
    await runtime.reconcile(new Set(["example.worker"]));
    expect(runtime.list()[0]).toMatchObject({ state: "active" });
  } finally {
    await runtime.reconcile(new Set());
    await rm(root, { recursive: true, force: true });
  }
});

it("builds filesystem as an independent CJS plugin and loads it through the local loader", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-standalone-plugin-"));
  try {
    await build({
      entryPoints: [pluginSourcePath("filesystem", "src/index.ts")],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: join(root, "dist", "index.cjs"),
    });
    await writePluginPackage(root, manifest);
    await cp(
      join(pluginPath("", "filesystem"), "dist/ui"),
      join(root, "dist/ui"),
      { recursive: true },
    );
    const source = await localPluginSource(root);
    expect(source.resourcePath).toBe(await realpath(root));
    const module = await source.load();
    const provider = await toolProviderFixture(
      (context) => activateCommandPlugin(module, context),
      {
        lifetime: new ResourceLifetime(),
        pluginId: manifest.id,
        storagePath: root,
        grantedPermissions: new Set(manifest.permissions),
        signal: new AbortController().signal,
      },
      manifest,
    );
    expect(
      (
        await provider.catalog({
          sessionId: "s",
          runId: "r",
          signal: new AbortController().signal,
        })
      ).definitions[0]!.id,
    ).toBe("filesystem_read");
    expect(
      await provider.invoke(
        "filesystem_read",
        { path: "." },
        {
          workspacePath: root,
          sessionId: "s",
          runId: "r",
          signal: new AbortController().signal,
        },
      ),
    ).toMatchObject({ type: "directory", empty: false });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
