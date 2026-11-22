import {
  assertServiceCallPermissions,
  type PluginContext,
  type PluginContributions,
  type PluginService,
} from "@yomni/plugin-sdk";

/** Use the accompanying counter manifest and package ID local.counter. In-memory demo. */
export async function activate(
  host: PluginContext,
): Promise<PluginContributions> {
  const states = new Map<string, { value: number; revision: number }>();
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const scopeKey = (projectId?: string) => projectId ?? "";
  const current = (key: string) => states.get(key) ?? { value: 0, revision: 0 };
  host.lifetime.defer(() => {
    listeners.clear();
    states.clear();
  });
  const service: PluginService = {
    contract: "local.counter.data",
    apiVersion: 1,
    transport: "clone",
    methods: {
      snapshot: {
        requiredPermissions: ["local.counter.read"],
        async call(_input, context) {
          assertServiceCallPermissions(context, ["local.counter.read"], {
            readOnly: true,
          });
          return current(scopeKey(context.projectId));
        },
      },
      increment: {
        requiredPermissions: ["local.counter.write"],
        async call(input, context) {
          assertServiceCallPermissions(context, ["local.counter.write"]);
          const amount = (input as { amount?: unknown })?.amount;
          if (
            !Number.isSafeInteger(amount) ||
            (amount as number) < 1 ||
            (amount as number) > 10
          )
            throw new Error("Choose an amount from 1 to 10");
          const key = scopeKey(context.projectId),
            previous = current(key);
          const next = {
            value: previous.value + (amount as number),
            revision: previous.revision + 1,
          };
          states.set(key, next);
          for (const emit of listeners.get(key) ?? []) emit(next);
          return next;
        },
      },
    },
    events: {
      changed: {
        requiredPermissions: ["local.counter.read"],
        subscribe(emit, context) {
          assertServiceCallPermissions(context, ["local.counter.read"], {
            readOnly: true,
          });
          const key = scopeKey(context.projectId),
            group = listeners.get(key) ?? new Set();
          listeners.set(key, group);
          group.add(emit);
          return () => {
            group.delete(emit);
            if (!group.size) listeners.delete(key);
          };
        },
      },
    },
  };
  return {
    permissions: [
      {
        id: "local.counter.read",
        title: "Read counter",
        description: "Read and observe this project's counter",
        scope: "project",
      },
      {
        id: "local.counter.write",
        title: "Update counter",
        description: "Increment this project's counter",
        scope: "project",
      },
    ],
    services: { "local.counter.data": service },
  };
}
