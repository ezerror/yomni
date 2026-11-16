import { join } from "node:path";
import { PluginRuntime, type PluginSource } from "@yomni/plugin-host";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
  type ServiceHandle,
} from "@yomni/contracts";
import { builtSource } from "../../../../tools/test-fixtures/run-owner";
import { ProjectClient } from "../../../../tools/test-fixtures/project-client";

/** Real packaged owner, never an injected desktop domain object. */
export async function projectOwnerSource(): Promise<PluginSource> {
  return builtSource("projects");
}

export async function workspaceResourceOwnerSource(): Promise<PluginSource> {
  return builtSource("workspaces");
}

export async function projectOwnerSources(): Promise<PluginSource[]> {
  return Promise.all([workspaceResourceOwnerSource(), projectOwnerSource()]);
}

export async function isolatedProjectOwner(
  root: string,
  wrapOperations?: (handle: ServiceHandle) => ServiceHandle,
) {
  const sources = await projectOwnerSources();
  const source = sources.find(
    (entry) => entry.manifest.id === "yomni.app-projects",
  )!;
  const storage = join(root, source.manifest.id);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  let handles!: Readonly<Record<string, ServiceHandle>>;
  const clientId = "test.project-client";
  let projects: ProjectClient | undefined;
  runtime.add({
    manifest: {
      id: clientId,
      name: "Project test consumer",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: ["yomni.app-projects.read", "yomni.app-projects.write"],
      consumes: {
        catalog: { ...PROJECT_CATALOG_CONTRACT, autoBind: true },
        operations: { ...PROJECT_OPERATIONS_CONTRACT, autoBind: true },
      },
    },
    load: async () => ({
      activate: async (host) => {
        handles = host.services!;
        host.lifetime.defer(async () => {
          await projects?.close();
        });
      },
    }),
  });
  for (const entry of sources) runtime.add(entry);
  await runtime.reconcile(
    new Set([...sources.map((entry) => entry.manifest.id), clientId]),
  );
  projects = new ProjectClient();
  await projects.connect(
    handles.catalog!,
    wrapOperations ? wrapOperations(handles.operations!) : handles.operations!,
  );
  return { projects, runtime, source, sources, storage };
}
