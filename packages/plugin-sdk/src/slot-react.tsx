import * as React from "react";
import type {
  PluginSlotsApi,
  PluginSlotMount,
  PluginSlotItem,
  PluginSlotSnapshot,
} from "@anypal/contracts";
function unavailableMessage() {
  return document.documentElement.lang.startsWith("zh")
    ? "此插件界面暂不可用，请启用或重新加载插件。"
    : "This plugin view is unavailable. Enable or reload the plugin.";
}
class SlotBoundary extends React.Component<
  { children: React.ReactNode },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  componentDidCatch(error: unknown) {
    console.warn("Plugin component failed", error);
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
}: {
  mount: PluginSlotMount;
  item: PluginSlotItem;
  ownerProps?: Readonly<Record<string, unknown>> | undefined;
}) {
  const [loaded, setLoaded] = React.useState<{
    component: React.ComponentType<Record<string, unknown>>;
    signal: AbortSignal;
  }>();
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    let alive = true;
    if (!mount.loadComponent) {
      setError("UI slots require a trusted host renderer");
      return;
    }
    const controller = new AbortController();
    const stop = mount.onDispose(() => controller.abort());
    void mount
      .loadComponent(item)
      .then((loaded) => {
        if (alive) setLoaded({ component: loaded as React.ComponentType<Record<string, unknown>>, signal: controller.signal });
      })
      .catch((error) => {
        console.warn("Plugin component could not be opened", error);
        if (alive) setError(String(error));
      });
    return () => {
      alive = false;
      stop();
      controller.abort();
    };
  }, [mount, item.handle]);
  if (error) return <span role="alert">{unavailableMessage()}</span>;
  if (!loaded) return null;
  const props = item.content.props as Record<string, unknown>;
  const command = {
    execute: (id: string, input: unknown) =>
      mount.invoke(item, { command: id, input }),
  };
  return (
    <SlotBoundary>
      {React.createElement(loaded.component, {
        ...props,
        ...ownerProps,
        api: {
          signal: loaded.signal,
          command,
          services: mount.services(item),
          slots: mount.slots(item),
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
    ready: snapshot !== undefined,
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
    render: (
      items = snapshot?.contributions ?? [],
      ownerProps?: Readonly<Record<string, unknown>>,
    ) => {
      if (snapshot?.diagnostics.length && !snapshot.contributions.length)
        return null;
      if (snapshot && snapshot.mode !== "ui")
        throw new Error(
          "Data slots must be rendered by their consuming component",
        );
      return (
        mount &&
        items.map((item) => (
          <SlotComponent
            key={item.handle}
            mount={mount}
            item={item}
            ownerProps={ownerProps}
          />
        ))
      );
    },
  };
}
