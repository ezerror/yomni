import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import modelPackage from "../../models/package.json";
import modelDeclaration from "../../models/yomni-manifest.json";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRuntime, parsePluginPackage } from "@yomni/plugin-host";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import type { PluginContext } from "@yomni/contracts/plugin";
import { activate } from "../src/index";
import { LocalEmbeddingsOwner } from "../src/owner";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";

it("rejects read-only and reduced-budget inference before starting the owned worker", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-local-authority-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  const backend = vi
    .spyOn(LocalEmbeddingsOwner.prototype, "embed")
    .mockResolvedValue([[0.5]]);
  let actor!: PluginContext;
  runtime.add({
    manifest: parsePluginPackage(modelPackage, modelDeclaration).manifest,
    load: async () =>
      createRequire(import.meta.url)("../../models/dist/index.cjs"),
  });
  runtime.add({
    manifest: parsePluginPackage(pkg, declaration).manifest,
    load: async () => __bindPluginModule({ activate }),
  });
  runtime.add({
    manifest: {
      id: "test.local-consumer",
      name: "Ordinary local model consumer",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: ["yomni.models.generate"],
      consumes: {
        inference: {
          contract: "yomni.models.local-embeddings.inference",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () =>
      __bindPluginModule({
        activate: async (context) => {
          actor = context;
          return {};
        },
      }),
  });
  try {
    await runtime.reconcile(
      new Set(["yomni.models", "yomni.local-embeddings", "test.local-consumer"]),
    );
    expect(runtime.list().filter((row) => row.state !== "active")).toEqual([]);
    const call = () =>
      actor.services!.inference!.call("embed", {
        model: "BAAI/bge-base-en-v1.5",
        texts: ["Hello"],
      });
    for (const policy of [
      { readOnly: true },
      { permissionBudget: ["yomni.fs.read"] },
    ])
      await expect(actor.withCallPolicy!(policy, call)).rejects.toMatchObject({
        code: "PERMISSION",
      });
    expect(backend).not.toHaveBeenCalled();
    expect(await call()).toEqual([[0.5]]);
    expect(backend).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.close();
    backend.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
