import * as React from "react";
import type {
  PluginSlotsApi,
  PluginSlotMount,
  PluginSlotItem,
  PluginSlotSnapshot,
} from "@yomni/contracts";

export { useHostSurfaceSnapshot } from "./host-surface-snapshot";

function unavailableMessage() {
  return document.documentElement.lang.startsWith("zh")
    ? "此插件界面暂不可用，请启用或重新加载插件。"
    : "This plugin view is unavailable. Enable or reload the plugin.";
}
class SlotBoundary extends React.Component<
  { children: React.ReactNode; onError(error: unknown): void },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  componentDidCatch(error: unknown) {
    console.warn("Plugin component failed", error);
    this.props.onError(error);
  }
  render() {
    return this.state.error ? (
      <span role="alert">{unavailableMessage()}</span>
    ) : (
      this.props.children
    );
  }
}
function SlotComponent({
  mount,
  item,
  ownerProps,
  component,
  onError,
}: {
  mount: PluginSlotMount;
  item: PluginSlotItem;
  ownerProps?: Readonly<Record<string, unknown>> | undefined;
  component: React.ComponentType<Record<string, unknown>>;
  onError(error: unknown): void;
}) {
  const lifetime = React.useMemo(
    () => ({ controller: new AbortController(), users: 0 }),
    [mount, item.handle],
  );
  React.useLayoutEffect(() => {
    lifetime.users++;
    const stop = mount.onDispose(() => lifetime.controller.abort());
    return () => {
      stop();
      lifetime.users--;
      // StrictMode's cleanup/setup pair keeps the same committed component.
      queueMicrotask(() => {
        if (!lifetime.users) lifetime.controller.abort();
      });
    };
  }, [mount, lifetime]);
  const props = item.content.props as Record<string, unknown>;
  const command = {
    execute: (id: string, input: unknown) =>
      mount.invoke(item, { command: id, input }),
  };
  return (
    <SlotBoundary onError={onError}>
      {React.createElement(component, {
        ...props,
        ...ownerProps,
        api: {
          signal: lifetime.controller.signal,
          command,
          services: mount.services(item),
          slots: mount.slots(item),
        },
      })}
    </SlotBoundary>
  );
}

/** Reports after the selected components can commit; the SDK owns no page policy. */
export interface SlotRenderLifecycle {
  onPreparation?(pending: boolean, error?: unknown): void;
}
interface ComponentResource {
  promise: Promise<void>;
  component?: React.ComponentType<Record<string, unknown>>;
  error?: unknown;
  failed?: boolean;
}
function prepareComponent(
  mount: PluginSlotMount,
  item: PluginSlotItem,
  resources: Map<string, ComponentResource>,
): ComponentResource {
  let resource = resources.get(item.handle);
  if (resource) return resource;
  const created: ComponentResource = { promise: Promise.resolve() };
  resources.set(item.handle, created);
  created.promise = Promise.resolve()
    .then(() => {
      if (!mount.loadComponent)
        throw new Error("UI slots require a trusted host renderer");
      return mount.loadComponent(item);
    })
    .then((component) => {
      created.component = component as React.ComponentType<
        Record<string, unknown>
      >;
    })
    .catch((error: unknown) => {
      created.error =
        error === undefined
          ? new Error("Plugin component could not be opened")
          : error;
      created.failed = true;
      throw error;
    });
  return created;
}
function SlotGroup({
  mount,
  items,
  scope,
  resources,
  ownerProps,
  onPreparation,
}: {
  mount: PluginSlotMount;
  items: readonly PluginSlotItem[];
  scope: string;
  resources: Map<string, ComponentResource>;
  ownerProps?: Readonly<Record<string, unknown>> | undefined;
  onPreparation?: SlotRenderLifecycle["onPreparation"];
}) {
  const [, refresh] = React.useReducer((value: number) => value + 1, 0);
  const selected = JSON.stringify(items.map((item) => item.handle));
  const last = React.useRef<
    | {
        mount: PluginSlotMount;
        scope: string;
        items: readonly PluginSlotItem[];
      }
    | undefined
  >(undefined);
  const failure = React.useRef<
    { selected: string; error: unknown } | undefined
  >(undefined);
  const prepared = items.every((item) => resources.get(item.handle)?.component);
  const failed = items.find((item) => resources.get(item.handle)?.failed);
  const error = failed
    ? resources.get(failed.handle)!.error
    : failure.current?.selected === selected
      ? failure.current.error
      : undefined;
  React.useEffect(() => {
    if (prepared || failed) return;
    let alive = true;
    const stop = mount.onDispose(() => {
      alive = false;
    });
    void Promise.all(
      items.map((item) => prepareComponent(mount, item, resources).promise),
    )
      .then(() => {
        if (alive) refresh();
      })
      .catch(() => {
        if (alive) refresh();
      });
    return () => {
      alive = false;
      stop();
    };
  }, [mount, scope, selected, resources, prepared, failed]);
  React.useLayoutEffect(() => {
    if (prepared && error === undefined) last.current = { mount, scope, items };
    onPreparation?.(!prepared && error === undefined, error);
  });
  const shown = prepared
    ? items
    : last.current?.mount === mount && last.current.scope === scope
      ? last.current.items
      : [];
  if (!shown.length && error !== undefined)
    return <span role="alert">{unavailableMessage()}</span>;
  return (
    <>
      {shown.map((item) => (
        <SlotComponent
          key={item.handle}
          mount={mount}
          item={item}
          component={resources.get(item.handle)!.component!}
          ownerProps={ownerProps}
          onError={(error) => {
            const cause =
              error === undefined
                ? new Error("Plugin component failed")
                : error;
            failure.current = { selected, error: cause };
            refresh();
            onPreparation?.(false, cause);
          }}
        />
      ))}
    </>
  );
}

export function useSlots({
  api,
  slot,
  context,
  active = true,
  preload = false,
}: {
  api: { slots: PluginSlotsApi };
  slot: string;
  context: Readonly<Record<string, unknown>>;
  active?: boolean;
  /** Prepare UI modules under this mount's capabilities before its owner renders them. */
  preload?: boolean;
}) {
  const [received, setSnapshot] = React.useState<{
    mount: PluginSlotMount;
    snapshot: PluginSlotSnapshot;
  }>();
  const [failure, setError] = React.useState<{
    api: typeof api;
    slot: string;
    context: string;
    error: string;
  }>();
  const [binding, setMount] = React.useState<{
    api: typeof api;
    slot: string;
    mount: PluginSlotMount;
  }>();
  const current = React.useRef(context);
  current.current = context;
  const contextKey = JSON.stringify(context);
  const mount =
    active && binding?.api === api && binding.slot === slot
      ? binding.mount
      : undefined;
  const snapshot =
    mount &&
    received?.mount === mount &&
    JSON.stringify(received.snapshot.context) === contextKey
      ? received.snapshot
      : undefined;
  const error =
    active &&
    failure?.api === api &&
    failure.slot === slot &&
    failure.context === contextKey
      ? failure.error
      : "";
  const opening = React.useRef<{
    mount: PluginSlotMount;
    key: string;
    resources: Map<string, ComponentResource>;
  } | undefined>(undefined);
  const resources = React.useMemo(() => {
    const pending = opening.current;
    return pending && pending.mount === mount && pending.key === contextKey
      ? pending.resources : new Map<string, ComponentResource>();
  }, [mount, contextKey]);
  const preloadRef = React.useRef(preload);
  preloadRef.current = preload;
  React.useEffect(() => {
    if (mount && opening.current?.mount === mount) opening.current = undefined;
    if (!preload || !mount || snapshot?.mode !== "ui") return;
    for (const item of snapshot.contributions)
      void prepareComponent(mount, item, resources).promise.catch(() => {});
  }, [preload, mount, snapshot, resources]);
  React.useLayoutEffect(() => {
    let alive = true,
      entry: PluginSlotMount | undefined,
      stop: (() => void) | undefined;
    setSnapshot(undefined);
    setMount(undefined);
    setError(undefined);
    if (active)
      void api.slots
        .mount({ slot, context: current.current })
        .then(async (value) => {
          entry = value;
          if (!alive) {
            await value.dispose();
            return;
          }
          setMount({ api, slot, mount: value });
          // Start all requested modules alongside sibling slots, without
          // waiting for the next React render and passive effect.
          const initial = { mount: value, key: JSON.stringify(current.current), resources: new Map<string, ComponentResource>() };
          opening.current = initial;
          stop = value.subscribe(
            (next) => {
              if (
                alive &&
                JSON.stringify(next.context) === JSON.stringify(current.current)
              ) {
                if (opening.current === initial && preloadRef.current && next.mode === "ui" && initial.key === JSON.stringify(next.context)) {
                  for (const item of next.contributions)
                    void prepareComponent(value, item, initial.resources).promise.catch(() => {});
                }
                setSnapshot({ mount: value, snapshot: next });
                setError(undefined);
              }
            },
            (error) => {
              if (alive) {
                setError({
                  api,
                  slot,
                  context: JSON.stringify(current.current),
                  error: String(error),
                });
              }
            },
          );
        })
        .catch((error) => {
          if (alive)
            setError({
              api,
              slot,
              context: JSON.stringify(current.current),
              error: String(error),
            });
        });
    return () => {
      alive = false;
      stop?.();
      if (opening.current?.mount === entry) opening.current = undefined;
      void entry?.dispose();
    };
  }, [api, slot, active]);
  React.useEffect(() => {
    if (!active || !mount || JSON.stringify(snapshot?.context) === contextKey)
      return;
    let alive = true;
    void mount
      .update({ context: current.current })
      .then((next) => {
        if (alive) {
          setSnapshot({ mount, snapshot: next });
          setError(undefined);
        }
      })
      .catch((error) => {
        if (alive)
          setError({ api, slot, context: contextKey, error: String(error) });
      });
    return () => {
      alive = false;
    };
  }, [mount, contextKey, active]);
  return {
    ready: snapshot !== undefined,
    context: snapshot?.context ?? context,
    contributions: snapshot?.contributions ?? [],
    diagnostics: snapshot?.diagnostics ?? [],
    error,
    prepare: React.useMemo(
      () => async (items: readonly PluginSlotItem[]) => {
        if (!mount) return;
        await Promise.all(
          items.map((item) => prepareComponent(mount, item, resources).promise),
        );
      },
      [mount, resources],
    ),
    invoke: async (
      item: PluginSlotItem,
      input: { command: string; input: unknown },
    ) => {
      if (!mount) throw new Error("Slot unavailable");
      return mount.invoke(item, input);
    },
    render: (
      items = snapshot?.contributions ?? [],
      ownerProps?: Readonly<Record<string, unknown>>,
      lifecycle?: SlotRenderLifecycle,
    ) => {
      if (snapshot?.diagnostics.length && !snapshot.contributions.length)
        return null;
      if (snapshot && snapshot.mode !== "ui")
        throw new Error(
          "Data slots must be rendered by their consuming component",
        );
      return (
        mount &&
        snapshot && (
          <SlotGroup
            key={contextKey}
            mount={mount}
            items={items}
            scope={contextKey}
            resources={resources}
            ownerProps={ownerProps}
            onPreparation={lifecycle?.onPreparation}
          />
        )
      );
    },
  };
}
