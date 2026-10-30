import type {
  PluginContext,
  ProjectCatalogEvent,
  ServiceHandle,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import { conversationDataSource } from "./conversation-data";
import { conversationOperationsSource } from "./conversation-operations";

/** One conversation domain provider with read/write, projections and live events. */
export function conversationProviderSource(
  ports: Parameters<typeof conversationOperationsSource>[0],
): {
  source: PluginSource;
  publishRunEvent: ReturnType<typeof conversationDataSource>["publishRunEvent"];
} {
  const operations = conversationOperationsSource(ports);
  const projection = conversationDataSource(ports.conversations);
  let knownProjects: ReadonlySet<string> | undefined;
  let revision = -1;
  const acceptProjects = (event: ProjectCatalogEvent) => {
    if (event.revision <= revision) return;
    const current = new Set(event.snapshot.items.map((project) => project.id));
    for (const removed of knownProjects ?? [])
      if (!current.has(removed)) ports.conversations.discardDrafts(removed);
    knownProjects = current;
    revision = event.revision;
  };
  const source: PluginSource = {
    manifest: {
      ...operations.manifest,
      name: "Conversations",
      description: "Conversation catalog, editing, history and live run events",
      permissions: [
        ...new Set([
          ...operations.manifest.permissions,
          ...projection.source.manifest.permissions,
        ]),
      ],
      provides: {
        ...operations.manifest.provides,
        ...projection.source.manifest.provides,
      },
      declarations: {
        ...operations.manifest.declarations,
        provides: {
          ...operations.manifest.declarations!.provides,
          access: [
            ...(operations.manifest.declarations!.provides?.access ?? []),
            ...(projection.source.manifest.declarations!.provides?.access ??
              []),
          ],
        },
      },
    },
    async load() {
      const domain = await operations.load();
      const history = await projection.source.load();
      return {
        async activate(context) {
          // A new provider generation may restart its revision; retained project IDs
          // still let us discard drafts removed while this consumer was disabled.
          revision = -1;
          await observeProjects(context, acceptProjects);
          const editing = await domain.activate(context);
          const observations = await history.activate(context);
          return {
            ...(editing ?? {}),
            ...(observations ?? {}),
            services: { ...editing?.services, ...observations?.services },
          };
        },
        async deactivate() {
          await history.deactivate?.();
          await domain.deactivate?.();
        },
      };
    },
  };
  return { source, publishRunEvent: projection.publishRunEvent };
}

async function observeProjects(
  context: PluginContext,
  accept: (event: ProjectCatalogEvent) => void,
): Promise<void> {
  const projects = context.services!.projects!;
  const open = async () => {
    // Subscribe before reading: changes during the snapshot request stay queued.
    const events = projects.subscribe("changed", { signal: context.signal });
    try {
      accept(
        (await projects.call(
          "snapshot",
          {},
          { signal: context.signal },
        )) as ProjectCatalogEvent,
      );
      return events;
    } catch (error) {
      await events.return?.();
      throw error;
    }
  };
  const first = await open();
  const consume = async (initial: ReturnType<ServiceHandle["subscribe"]>) => {
    let events = initial;
    while (!context.signal.aborted) {
      try {
        for await (const event of events) accept(event as ProjectCatalogEvent);
        return;
      } catch (error) {
        if (context.signal.aborted) return;
        const code = (error as { code?: string })?.code;
        if (code !== "TIMEOUT" && code !== "BUFFER_OVERFLOW") throw error;
        // A fresh snapshot reconciles changes missed during channel renewal.
        events = await open();
      }
    }
  };
  void consume(first).catch((error) => {
    if (!context.signal.aborted)
      console.warn("Conversation project subscription failed", error);
  });
}
