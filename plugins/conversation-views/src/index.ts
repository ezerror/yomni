import { uiKinds, uiSlots, uiContributions } from "./ui-contributions";
import type {
  PluginContext,
  PluginModule,
  ProjectCatalogEvent,
  ServiceHandle,
} from "@anypal/contracts";
import { conversationOperations } from "./operations";
import { conversationHistory } from "./history";
import { conversationClient } from "./conversation-clients";

let knownProjects: ReadonlySet<string> | undefined;

/** Browsing and activity are projections; persistent records remain with the data owners. */
export const activate: PluginModule["activate"] = async (host) => {
  await observeProjects(host);
  const editing = conversationOperations(host);
  const history = await conversationHistory(host);
  return { ...editing, kinds: uiKinds, slots: uiSlots, slotContributions: uiContributions, services: { ...editing.services, ...history.services } };
};

async function observeProjects(host: PluginContext): Promise<void> {
  const projects = host.services?.projects;
  if (!projects) return;
  const conversations = conversationClient(host);
  let revision = -1;
  const accept = async (event: ProjectCatalogEvent) => {
    if (event.revision <= revision) return;
    const current = new Set(event.snapshot.items.map((project) => project.id));
    for (const removed of knownProjects ?? []) {
      if (!current.has(removed)) await conversations.discardDrafts(removed);
    }
    knownProjects = current;
    revision = event.revision;
  };
  const open = async () => {
    const events = projects.subscribe("changed", { signal: host.signal });
    try {
      await accept(
        (await projects.call(
          "snapshot",
          {},
          { signal: host.signal },
        )) as ProjectCatalogEvent,
      );
      return events;
    } catch (error) {
      await events.return?.();
      throw error;
    }
  };
  const initial = await open();
  host.lifetime.defer(async () => {
    await initial.return?.();
  });
  void (async () => {
    let events: ReturnType<ServiceHandle["subscribe"]> = initial;
    while (!host.signal.aborted) {
      try {
        for await (const event of events)
          await accept(event as ProjectCatalogEvent);
        return;
      } catch (error) {
        if (host.signal.aborted) return;
        const code = (error as { code?: string })?.code;
        if (code !== "TIMEOUT" && code !== "BUFFER_OVERFLOW") throw error;
        events = await open();
      }
    }
  })().catch((error) => {
    if (!host.signal.aborted)
      console.warn("Conversation project subscription ended", error);
  });
}
