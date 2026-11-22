import { yomni } from "@yomni/plugin-sdk";
import type { ProjectCatalogEvent } from "@yomni/contracts";

/** Merge project-manifest.json into a frontend template. Close before changing page scope. */
export async function observeProjects(
  apply: (event: ProjectCatalogEvent) => void,
  report: (error: unknown) => void,
) {
  const channel = await yomni.services.open({
    alias: "projects",
    method: "changed",
    kind: "subscription",
  });
  let active = true,
    revision = -1;
  const commit = (event: ProjectCatalogEvent) => {
    if (active && event.revision > revision) {
      revision = event.revision;
      apply(event);
    }
  };
  const observing = (async () => {
    try {
      while (active) {
        const chunk = await yomni.services.next(channel.id);
        if (chunk.done)
          throw new Error("Project observation ended; reconnect and refresh");
        commit(chunk.value as ProjectCatalogEvent);
      }
    } catch (error) {
      if (active) report(error);
    }
  })();
  try {
    commit(
      await yomni.services.call<ProjectCatalogEvent>(
        "projects",
        "snapshot",
        {},
      ),
    );
  } catch (error) {
    active = false;
    await yomni.services.close(channel.id);
    await observing;
    throw error;
  }
  return async () => {
    active = false;
    await yomni.services.close(channel.id);
    await observing;
  };
}
export async function renameProject(id: string, name: string) {
  // A catalog can list all projects, while the page inherits its opening project.
  // Use the actual user-selected catalog item as the operation's data scope.
  await yomni.services.call(
    "projectOperations",
    "rename",
    { id, name },
    {
      scope: { projectId: id },
    },
  );
}
