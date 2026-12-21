import type {
  PluginSlotRequest,
  PluginSlotSnapshot,
  PluginSlotsApi,
  PluginSlotMount,
  PluginSlotItem,
  PluginSlotComponentApi,
  PluginSlotServiceRequest,
} from "@yomni/contracts";
import { createFrontendServiceTransport } from "./frontend-services";
/** Transport-neutral client. Source identity and scope are never client arguments. */
export function createSlotsApi(
  call: (request: PluginSlotRequest) => Promise<unknown>,
  onInvalidate: (listener: () => void) => () => void,
  loadComponent?: (
    source: string,
    name: string,
    api: PluginSlotComponentApi,
  ) => Promise<unknown>,
  // Only owners that subscribe immediately can retain an opening listener.
  observeOpening = false,
): PluginSlotsApi {
  return {
    call,
    async mount(input) {
      // Close the mount/subscribe race before dispatch. A clean first
      // subscription can use the returned snapshot without another round trip.
      let dirty = false;
      const stopOpening = observeOpening ? onInvalidate(() => { dirty = true; }) : undefined;
      type ComponentModule = { source: string; export: string };
      let opened: {
        id: string;
        snapshot: PluginSlotSnapshot;
        initialModule?: { handle: string; module: ComponentModule };
      };
      try {
        opened = (await call({ operation: "mount", ...input })) as typeof opened;
      } catch (error) {
        stopOpening?.();
        throw error;
      }
      const controller = new AbortController();
      let latest = opened.snapshot;
      // A bundled module belongs only to synchronous subscribers of this
      // opening. Never retain its source for updates or a later selection.
      let initial = stopOpening && !dirty ? opened.initialModule : undefined;
      opened = { id: opened.id, snapshot: latest };
      const listeners = new Set<() => void>();
      if (stopOpening) listeners.add(stopOpening);
      const subscribers = new Set<(snapshot: PluginSlotSnapshot) => void>();
      const capabilities = new Map<string, PluginSlotComponentApi>();
      const update = (snapshot: PluginSlotSnapshot) => {
        if (snapshot.revision >= latest.revision) {
          if (snapshot.revision !== latest.revision) capabilities.clear();
          initial = undefined;
          latest = snapshot;
        }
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
      const componentApi = (item: PluginSlotItem): PluginSlotComponentApi => {
        let api = capabilities.get(item.handle);
        if (!api) {
          api = {
            services: createFrontendServiceTransport((operation, input) =>
              request({
                operation: "service",
                mount: opened.id,
                handle: item.handle,
                request: {
                  operation,
                  ...(input as object),
                } as PluginSlotServiceRequest,
              }),
            ),
            slots: createSlotsApi(
              (input) =>
                request({
                  operation: "nested",
                  mount: opened.id,
                  handle: item.handle,
                  request: input,
                }),
              onInvalidate,
              loadComponent,
            ),
          };
          capabilities.set(item.handle, api);
        }
        return api;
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
        async renderView(item, action) {
          return (await request({
            operation: "renderView",
            mount: opened.id,
            handle: item.handle,
            ...(action ? { action } : {}),
          })) as import("@yomni/contracts").PluginUiView;
        },
        async invoke(item, input) {
          return request({
            operation: "invoke",
            mount: opened.id,
            handle: item.handle,
            ...input,
          });
        },
        services: (item) => componentApi(item).services,
        slots: (item) => componentApi(item).slots,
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
          if (initial) queueMicrotask(() => { initial = undefined; });
          const stop = onInvalidate(() => {
            initial = undefined;
            void refresh();
          });
          const cleanup = () => {
            alive = false;
            stop();
            listeners.delete(cleanup);
            subscribers.delete(listener);
          };
          listeners.add(cleanup);
          const first = stopOpening && listeners.delete(stopOpening);
          if (first) stopOpening();
          if (!first || dirty) void refresh();
          return cleanup;
        },
        async dispose() {
          if (controller.signal.aborted) return;
          controller.abort(new DOMException("Slot disposed", "AbortError"));
          initial = undefined;
          capabilities.clear();
          for (const stop of [...listeners]) stop();
          await call({ operation: "dispose", mount: opened.id }).catch(
            () => {},
          );
        },
        ...(loadComponent
          ? {
              async loadComponent(item) {
                controller.signal.throwIfAborted();
                const bundled = initial;
                initial = undefined;
                const module =
                  !dirty && bundled?.handle === item.handle
                    ? bundled.module
                    : (await request({
                        operation: "module",
                        mount: opened.id,
                        handle: item.handle,
                      })) as ComponentModule;
                const component = await loadComponent(
                  module.source,
                  module.export,
                  componentApi(item),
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
