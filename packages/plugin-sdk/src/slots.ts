import type {
  PluginSlotRequest,
  PluginSlotSnapshot,
  PluginSlotsApi,
  PluginSlotMount,
} from "@anypal/contracts";
/** Transport-neutral client. Source identity and scope are never client arguments. */
export function createSlotsApi(
  call: (request: PluginSlotRequest) => Promise<unknown>,
  onInvalidate: (listener: () => void) => () => void,
  loadComponent?: (source: string, name: string) => Promise<unknown>,
): PluginSlotsApi {
  return {
    async mount(input) {
      const opened = (await call({ operation: "mount", ...input })) as {
        id: string;
        snapshot: PluginSlotSnapshot;
      };
      const controller = new AbortController();
      let latest = opened.snapshot;
      const listeners = new Set<() => void>();
      const subscribers = new Set<(snapshot: PluginSlotSnapshot) => void>();
      const update = (snapshot: PluginSlotSnapshot) => {
        if (snapshot.revision >= latest.revision) latest = snapshot;
        return latest;
      };
      const request = async (
        input: Exclude<PluginSlotRequest, { operation: "mount" }>,
      ) => {
        controller.signal.throwIfAborted();
        const result = await call(input);
        controller.signal.throwIfAborted();
        return result;
      };
      const mount: PluginSlotMount = {
        id: opened.id,
        onDispose(listener) {
          const abort = () => listener();
          if (controller.signal.aborted) listener();
          else
            controller.signal.addEventListener("abort", abort, { once: true });
          return () => controller.signal.removeEventListener("abort", abort);
        },
        async snapshot() {
          return update(
            (await request({
              operation: "snapshot",
              mount: opened.id,
            })) as PluginSlotSnapshot,
          );
        },
        async update(input) {
          const next = update(
            (await request({
              operation: "update",
              mount: opened.id,
              ...input,
            })) as PluginSlotSnapshot,
          );
          for (const listener of subscribers) listener(next);
          return next;
        },
        async invoke(item, input) {
          return request({
            operation: "invoke",
            mount: opened.id,
            handle: item.handle,
            ...input,
          });
        },
        subscribe(listener, onError) {
          let alive = true,
            sequence = 0;
          const refresh = async () => {
            const selected = ++sequence;
            try {
              const next = await mount.snapshot();
              if (alive && sequence === selected) listener(next);
            } catch (error) {
              if (alive && !controller.signal.aborted) onError?.(error);
            }
          };
          subscribers.add(listener);
          listener(latest);
          const stop = onInvalidate(() => {
            void refresh();
          });
          const cleanup = () => {
            alive = false;
            stop();
            listeners.delete(cleanup);
            subscribers.delete(listener);
          };
          listeners.add(cleanup);
          void refresh();
          return cleanup;
        },
        async dispose() {
          if (controller.signal.aborted) return;
          controller.abort(new Error("Slot disposed"));
          for (const stop of [...listeners]) stop();
          await call({ operation: "dispose", mount: opened.id }).catch(
            () => {},
          );
        },
        ...(loadComponent
          ? {
              async loadComponent(item) {
                const module = (await request({
                  operation: "module",
                  mount: opened.id,
                  handle: item.handle,
                })) as { source: string; export: string };
                const component = await loadComponent(
                  module.source,
                  module.export,
                );
                controller.signal.throwIfAborted();
                return component;
              },
            }
          : {}),
      };
      return mount;
    },
  };
}
/** Small data adapter for ordinary menu components, outside the slot runtime. */
export function resolveMenuInput(
  bindings: Readonly<Record<string, unknown>>,
  context: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(bindings).map(([key, input]) => {
      if (["__proto__", "constructor", "prototype"].includes(key))
        throw new Error("Invalid menu parameter");
      const binding = input as { from: string; path?: string; value?: unknown };
      if (binding.from === "value")
        return [key, structuredClone(binding.value)];
      if (binding.from !== "context" || !binding.path)
        throw new Error("Invalid context binding");
      let value: unknown = context;
      for (const name of binding.path.split(".")) {
        if (
          ["__proto__", "constructor", "prototype"].includes(name) ||
          !value ||
          typeof value !== "object" ||
          !Object.hasOwn(value, name)
        )
          throw new Error("Missing menu context: " + binding.path);
        value = (value as Record<string, unknown>)[name];
      }
      if (value === undefined)
        throw new Error("Missing menu context: " + binding.path);
      return [key, value];
    }),
  );
}
