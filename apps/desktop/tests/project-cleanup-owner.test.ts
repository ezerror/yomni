import type { ConfigurationCleanupScope } from "@yomni/contracts/configuration-lifecycle";
import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
} from "@yomni/contracts";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { configurationLifecycleSource } from "../src/main/platform/configuration-lifecycle-source";

it("lets the actual project owner remove its record and clear scoped configuration through an ordinary provider", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-project-cleanup-owner-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  const forget = vi.fn(async (_scope: ConfigurationCleanupScope) => {});
  let context!: PluginContext;
  try {
    runtime.add(configurationLifecycleSource({ forget }));
    const sources = await Promise.all(
      ["workspaces", "projects"].map((name) =>
        localPluginSource(resolve("../../plugins", name)),
      ),
    );
    for (const source of sources) runtime.add(source);
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.project-ui",
        name: "Project UI",
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: ["yomni.app-projects.read", "yomni.app-projects.write"],
        declarations: {},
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
        "yomni.configuration",
        ...sources.map((item) => item.manifest.id),
        "example.project-ui",
      ]),
    );
    expect(
      runtime.list().every((item) => item.state === "active"),
      JSON.stringify(
        runtime.list().map((item) => [item.manifest.id, item.error]),
      ),
    ).toBe(true);
    const path = join(root, "folder");
    await mkdir(path);
    await context.services!.operations!.call("importDirectory", { path });
    const snapshot = (await context.services!.catalog!.call("list", {})) as {
      activeId: string;
    };
    await context.services!.operations!.call("remove", {
      id: snapshot.activeId,
    });
    expect(forget).toHaveBeenCalledExactlyOnceWith({
      projectId: snapshot.activeId,
    });
    expect(await context.services!.catalog!.call("pendingCleanup", {})).toEqual(
      [],
    );
    expect(
      JSON.parse(
        await readFile(join(root, "yomni.app-projects/catalog.json"), "utf8"),
      ).pendingPluginCleanupIds,
    ).toEqual([]);
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
