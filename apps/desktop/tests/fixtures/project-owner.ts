import { join } from "node:path";
import { PluginRuntime, type PluginSource } from "@anypal/plugin-host";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
  type ServiceHandle,
} from "@anypal/contracts";
import { builtPlugin } from "../built-plugin";
import { ProjectClient } from "../../src/main/projects/project-client";

/** Real packaged owner, never an injected desktop domain object. */
export async function projectOwnerSource(): Promise<PluginSource> {
  return (await builtPlugin("pal.app-projects")).source;
}

export async function workspaceResourceOwnerSource(): Promise<PluginSource> {
  return (await builtPlugin("pal.workspace-resources")).source;
}

export async function projectOwnerSources(): Promise<PluginSource[]> {
  return Promise.all([workspaceResourceOwnerSource(), projectOwnerSource()]);
}

export async function connectProjectClient(
  runtime: Pick<PluginRuntime, "services">,
  wrapOperations: (handle: ServiceHandle) => ServiceHandle = (handle) => handle,
): Promise<ProjectClient> {
  const catalog = runtime.services.hostHandle(
    { provider: "pal.app-projects", service: "pal.app-projects.catalog" },
    PROJECT_CATALOG_CONTRACT,
  );
  const operations = runtime.services.hostHandle(
    { provider: "pal.app-projects", service: "pal.app-projects.operations" },
    PROJECT_OPERATIONS_CONTRACT,
  );
  const client = new ProjectClient();
  await client.connect(catalog, wrapOperations(operations));
  return client;
}

export async function isolatedProjectOwner(
  root: string,
  wrapOperations?: (handle: ServiceHandle) => ServiceHandle,
) {
  const sources = await projectOwnerSources();
  const source = sources.find(
    (entry) => entry.manifest.id === "pal.app-projects",
  )!;
  const storage = join(root, source.manifest.id);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  for (const entry of sources) runtime.add(entry);
  await runtime.reconcile(new Set(sources.map((entry) => entry.manifest.id)));
  const projects = await connectProjectClient(runtime, wrapOperations);
  return { projects, runtime, source, sources, storage };
}
