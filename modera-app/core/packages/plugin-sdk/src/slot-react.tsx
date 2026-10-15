import * as React from "react";
import type {
  PluginSlotsApi,
  PluginSlotMount,
  PluginSlotItem,
  PluginSlotSnapshot,
} from "@modera/contracts";
class SlotBoundary extends React.Component<
  { children: React.ReactNode },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <span role="alert">插件组件加载失败</span>
    ) : (
      this.props.children
    );
  }
}
function SlotComponent({
  mount,
  item,
}: {
  mount: PluginSlotMount;
  item: PluginSlotItem;
}) {
  const [component, setComponent] =
    React.useState<React.ComponentType<Record<string, unknown>>>();
  const [error, setError] = React.useState("");
  const controller = React.useMemo(
    () => new AbortController(),
    [mount, item.handle],
  );
  const signal = controller.signal;
  React.useEffect(
    () => mount.onDispose(() => controller.abort()),
    [mount, controller],
  );
  React.useEffect(() => {
    let alive = true;
    if (!mount.loadComponent) {
      setError("UI slots require a trusted host renderer");
      return;
    }
    void mount
      .loadComponent(item)
      .then((loaded) => {
        if (alive)
          setComponent(
            () => loaded as React.ComponentType<Record<string, unknown>>,
          );
      })
      .catch((error) => {
        if (alive) setError(String(error));
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [mount, item.handle, controller]);
  if (error) return <span role="alert">{error}</span>;
  if (!component) return null;
  const props = item.content.props as Record<string, unknown>;
  return (
    <SlotBoundary>
      {React.createElement(component, {
        ...props,
        api: {
          signal,
          commands: {
            execute: (command: string, input: unknown) =>
              mount.invoke(item, { command, input }),
          },
        },
      })}
    </SlotBoundary>
  );
}
export function useSlots({
  api,
  slot,
  context,
  active = true,
}: {
  api: { slots: PluginSlotsApi };
  slot: string;
  context: Readonly<Record<string, unknown>>;
  active?: boolean;
}) {
  const [snapshot, setSnapshot] = React.useState<PluginSlotSnapshot>();
  const [error, setError] = React.useState("");
  const [mount, setMount] = React.useState<PluginSlotMount>();
  const current = React.useRef(context);
  current.current = context;
  const contextKey = JSON.stringify(context);
  React.useEffect(() => {
    let alive = true,
      entry: PluginSlotMount | undefined,
      stop: (() => void) | undefined;
    setSnapshot(undefined);
    setMount(undefined);
    setError("");
    if (active)
      void api.slots
        .mount({ slot, context: current.current })
        .then(async (value) => {
          entry = value;
          if (!alive) {
            await value.dispose();
            return;
          }
          if (
            JSON.stringify((await value.snapshot()).context) !==
            JSON.stringify(current.current)
          )
            await value.update({ context: current.current });
          if (!alive) {
            await value.dispose();
            return;
          }
          setMount(value);
          stop = value.subscribe(
            (next) => {
              if (alive) setSnapshot(next);
            },
            (error) => {
              if (alive) {
                setSnapshot(undefined);
                setError(String(error));
              }
            },
          );
        })
        .catch((error) => {
          if (alive) setError(String(error));
        });
    return () => {
      alive = false;
      stop?.();
      void entry?.dispose();
    };
  }, [api, slot, active]);
  React.useEffect(() => {
    if (!active || !mount || JSON.stringify(snapshot?.context) === contextKey)
      return;
    let alive = true;
    setSnapshot(undefined);
    void mount
      .update({ context: current.current })
      .then((next) => {
        if (alive) setSnapshot(next);
      })
      .catch((error) => {
        if (alive) setError(String(error));
      });
    return () => {
      alive = false;
    };
  }, [mount, contextKey, active]);
  return {
    context: snapshot?.context ?? context,
    contributions: snapshot?.contributions ?? [],
    diagnostics: snapshot?.diagnostics ?? [],
    error,
    invoke: async (
      item: PluginSlotItem,
      input: { command: string; input: unknown },
    ) => {
      if (!mount) throw new Error("Slot unavailable");
      return mount.invoke(item, input);
    },
    render: (items = snapshot?.contributions ?? []) => {
      if (snapshot?.diagnostics.length && !snapshot.contributions.length)
        return null;
      if (snapshot && snapshot.mode !== "ui")
        throw new Error(
          "Data slots must be rendered by their consuming component",
        );
      return (
        mount &&
        items.map((item) => (
          <SlotComponent key={item.handle} mount={mount} item={item} />
        ))
      );
    },
  };
}
