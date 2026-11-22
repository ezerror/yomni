import type { PluginContext, ServiceCallScope } from "@yomni/contracts/plugin";
import type { ProjectCatalogEvent } from "@yomni/contracts";

/** Compose into a Node template. The caller owns `scope.signal` and awaits stop(). */
export async function watchProjects(
  host: PluginContext,
  scope: ServiceCallScope,
  apply: (value: ProjectCatalogEvent) => void,
) {
  const catalog = host.services?.projects;
  if (!catalog)
    throw new Error(
      "Enable the project provider and grant project read access",
    );
  const controller = new AbortController();
  const signal = AbortSignal.any([
    host.signal,
    controller.signal,
    ...(scope.signal ? [scope.signal] : []),
  ]);
  const execution = { ...scope, signal };
  let revision = -1;
  const commit = (value: ProjectCatalogEvent) => {
    if (!signal.aborted && value.revision > revision) {
      revision = value.revision;
      apply(value);
    }
  };
  const events = catalog.subscribe("changed", execution);
  let failure: unknown;
  const observing = (async () => {
    try {
      for await (const event of events) commit(event as ProjectCatalogEvent);
      if (!signal.aborted)
        failure = new Error("Project observation ended; reconnect and refresh");
    } catch (error) {
      if (!signal.aborted) failure = error;
    }
  })();
  try {
    commit(
      (await catalog.call("snapshot", {}, execution)) as ProjectCatalogEvent,
    );
  } catch (error) {
    controller.abort();
    await events.return?.();
    await observing;
    throw error;
  }
  return {
    check() {
      signal.throwIfAborted();
      if (failure) throw failure;
    },
    async stop() {
      controller.abort();
      await events.return?.();
      await observing;
    },
  };
}

export async function renameProject(
  host: PluginContext,
  id: string,
  name: string,
  scope: ServiceCallScope,
) {
  const operations = host.services?.projectOperations;
  if (!operations)
    throw new Error(
      "Enable the project provider and grant project write access",
    );
  await operations.call("rename", { id, name }, scope);
}
