import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRuntime, type PluginSource } from "@yomni/plugin-host";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { projectOwnerSources } from "./fixtures/project-owner";

it("keeps an independent execution lease when the project owner stops", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-execution-resources-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  const EXECUTION_RESOURCES_OWNER = "test.execution-resources";
  let resources!: WorkspaceResourceClient;
  const executionResourcesSource: PluginSource = {
    manifest: {
      id: EXECUTION_RESOURCES_OWNER,
      name: "Execution resource consumer",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: [
        "yomni.workspace-resources.manage",
        "yomni.workspace-resources.use",
      ],
      consumes: {
        resources: {
          contract: "yomni.workspaces.resources",
          apiVersion: 1,
          autoBind: true,
        },
        leases: {
          contract: "yomni.workspaces.leases",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (host) => {
        resources = new WorkspaceResourceClient(
          host.services!.resources!,
          host.services!.leases!,
        );
      },
    }),
  };
  try {
    const sources = await projectOwnerSources();
    for (const source of [...sources, executionResourcesSource])
      runtime.add(source);
    const selected = new Set([
      ...sources.map((source) => source.manifest.id),
      EXECUTION_RESOURCES_OWNER,
    ]);
    await runtime.reconcile(selected);
    const directory = await resources.allocate();
    const lease = await resources.acquire(directory.id);
    selected.delete("yomni.app-projects");
    await runtime.reconcile(selected);
    expect(runtime.available(EXECUTION_RESOURCES_OWNER)).toBe(true);
    expect(lease.signal.aborted).toBe(false);
    lease.assertActive();
    expect((await resources.busy(directory.id)).leases).toBe(1);
    await runtime.reconcile(new Set());
    expect(lease.signal.aborted).toBe(true);
    expect(() => lease.assertActive()).toThrow();
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
