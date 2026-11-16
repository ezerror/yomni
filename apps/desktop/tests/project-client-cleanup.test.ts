import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
  type PluginContext,
} from "@yomni/contracts";
import { ProjectClient } from "../../../tools/test-fixtures/project-client";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";

it("reconnects the read projection with durable cleanup intact and acknowledges it through the new connection", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-project-client-cleanup-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  const projects = new ProjectClient();
  let context!: PluginContext;
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const sources = await Promise.all(
      ["workspaces", "projects"].map((name) =>
        localPluginSource(resolve("../../plugins", name)),
      ),
    );
    for (const source of sources) runtime.add(source);
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.project-client",
        name: "Project client",
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        declarations: {},
        permissions: ["yomni.app-projects.read", "yomni.app-projects.write"],
        consumes: {
          catalog: { ...PROJECT_CATALOG_CONTRACT, autoBind: true },
          operations: { ...PROJECT_OPERATIONS_CONTRACT, autoBind: true },
        },
      }),
      load: async () => ({
        activate: async (host) => {
          context = host;
        },
      }),
    });
    await runtime.reconcile(
      new Set([
        ...sources.map((source) => source.manifest.id),
        "example.project-client",
      ]),
    );
    const catalog = context.services!.catalog!,
      operations = context.services!.operations!;
    await projects.connect(catalog, operations);
    const path = join(root, "work");
    await mkdir(path);
    await projects.importDirectory(path);
    const id = projects.snapshot().activeId;
    await operations.call("removeForCleanup", { id });
    await projects.disconnect();
    expect(projects.isConnected()).toBe(false);
    await projects.connect(
      context.services!.catalog!,
      context.services!.operations!,
    );
    expect(projects.isConnected()).toBe(true);
    expect(projects.pendingPluginCleanupIds()).toEqual([id]);
    await projects.markPluginCleanupDone(id);
    expect(
      JSON.parse(
        await readFile(join(root, "yomni.app-projects/catalog.json"), "utf8"),
      ).pendingPluginCleanupIds,
    ).toEqual([]);
    expect(projects.pendingPluginCleanupIds()).toEqual([]);
  } finally {
    await projects.close();
    await runtime.close();
    warning.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
