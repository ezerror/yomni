import type { RunEvent } from "@yomni/contracts";
import type { PluginSource } from "@yomni/plugin-host";
import { runProtocolSource } from "./run-protocol";

/** Standard RunQuery event source for projection tests; it owns no execution. */
export function runEventsFixture() {
  const listeners = new Set<(event: RunEvent) => void>();
  const source = runProtocolSource();
  const load = source.load.bind(source);
  const events: PluginSource = {
    ...source,
    load: async () => {
      const module = await load();
      return {
        activate: async (host) => {
          const contributions = (await module.activate(host))!;
          const query = contributions.services!["yomni.runs.query"]!;
          return {
            ...contributions,
            services: {
              ...contributions.services,
              "yomni.runs.query": {
                ...query,
                events: {
                  event: {
                    requiredPermissions: ["yomni.runs.read"],
                    subscribe(emit) {
                      listeners.add(emit);
                      return () => listeners.delete(emit);
                    },
                  },
                },
              },
            },
          };
        },
      };
    },
  };
  return {
    source: events,
    emit(event: RunEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}
