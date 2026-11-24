import { uiDescriptorSlotId } from "@yomni/contracts";
import * as React from "react";
import type {
  PluginSlotItem,
  PluginSlotMount,
  PluginWorkspaceModeProps,
} from "@yomni/contracts";
import { Button } from "@yomni/ui/primitives";
import { Tabs, TabsList, TabsTrigger, Tooltip } from "@yomni/ui";
import { DialogNotice } from "@yomni/ui/dialog";
import { usePanels } from "./features/panels/PanelProvider";
import { usePluginUi } from "./features/plugin-ui/PluginUiProvider";
import { useStableEvent } from "./hooks/useStableEvent";
import type { WorkspaceModeEntry } from "@yomni/contracts/application-ui";
import { panelIcon } from "./features/panels/panel-icons";
import { WorkspaceModeLayoutFrame } from "./workspace-mode-layout";
export type {
  WorkspaceModeEntry,
  WorkspaceModes,
} from "@yomni/contracts/application-ui";

export function workspaceModeEntries(
  mount: PluginSlotMount,
  items: readonly PluginSlotItem[],
  locale: string,
): WorkspaceModeEntry[] {
  return items
    .map((item) => {
      const content = item.content;
      const locales = content.locales as
        | Record<string, { title?: string }>
        | undefined;
      const translated =
        locales?.[locale] ??
        (locale.startsWith("zh") ? locales?.["zh-CN"] : undefined);
      return {
        item,
        mount,
        title: translated?.title || String(content.title || "Workspace"),
        order: Number(content.order) || 0,
        isDefault: content.default === true,
      };
    })
    .sort((a, b) => a.order - b.order || a.item.id.localeCompare(b.item.id));
}

export function selectWorkspaceMode(
  entries: readonly WorkspaceModeEntry[],
  saved?: string,
): WorkspaceModeEntry | undefined {
  return (
    entries.find((entry) => entry.item.id === saved) ??
    entries.find((entry) => entry.isDefault) ??
    entries[0]
  );
}

export function WorkspaceModePicker({
  entries,
  active,
  onSelect,
  locale,
}: {
  entries: readonly WorkspaceModeEntry[];
  active?: WorkspaceModeEntry | undefined;
  onSelect(id: string): void;
  locale: string;
}) {
  return (
    <Tabs
      value={active?.item.id ?? ""}
      onValueChange={onSelect}
      variant="pill"
      tone="neutral"
      size="small"
      className="workspace-mode-switch"
    >
      <TabsList
        aria-label={locale.startsWith("zh") ? "工作模式" : "Workspace mode"}
      >
        {entries.map((entry) => {
          const Icon = panelIcon(String(entry.item.content.icon ?? ""));
          return (
            <TabsTrigger
              key={entry.item.id}
              value={entry.item.id}
              aria-label={entry.title}
            >
              <Tooltip content={entry.title} side="bottom">
                <span className="workspace-mode-option">
                  <Icon size={16} aria-hidden="true" selected={false} />
                  {entry.item.id === active?.item.id && (
                    <span className="workspace-mode-name">{entry.title}</span>
                  )}
                </span>
              </Tooltip>
            </TabsTrigger>
          );
        })}
      </TabsList>
    </Tabs>
  );
}

export function WorkspaceModeRenderer({
  entry,
  entries,
  props,
  renderSharedLayout,
}: {
  entry?: WorkspaceModeEntry | undefined;
  entries?: readonly WorkspaceModeEntry[];
  props: PluginWorkspaceModeProps<React.ReactNode>;
  renderSharedLayout?: (
    content?: import("@yomni/contracts").WorkspaceModeLayout<React.ReactNode>,
  ) => React.ReactNode;
}) {
  const panels = usePanels();
  const { descriptors } = usePluginUi();
  const openPanel = useStableEvent(async (id: string, resource?: string) => {
    props.api.signal.throwIfAborted();
    const descriptor = descriptors.find(
      (item) =>
        item.id === id &&
        item.owner === entry?.item.owner &&
        uiDescriptorSlotId(item) === "yomni.app-conversations.panels",
    );
    if (!descriptor)
      throw new Error("Panel is unavailable for this workspace mode");
    panels.open(id, descriptor.launcher?.title ?? id, resource);
  });
  const api = React.useMemo(
    () => ({
      ...props.api,
      openPanel: async (id: string, resource?: string) => {
        props.api.signal.throwIfAborted();
        await openPanel(id, resource);
      },
    }),
    [props.api, openPanel],
  );
  const pending = React.useRef(
    new Map<
      string,
      {
        mount: PluginSlotMount;
        promise: Promise<unknown>;
      }
    >(),
  );
  const [loaded, setLoaded] = React.useState(
    new Map<
      string,
      {
        mount: PluginSlotMount;
        component: React.ComponentType<
          PluginWorkspaceModeProps<React.ReactNode>
        >;
      }
    >(),
  );
  const [failed, setFailed] = React.useState("");
  const [attempt, nextAttempt] = React.useReducer(
    (value: number) => value + 1,
    0,
  );
  const retry = () => {
    if (entry) pending.current.delete(entry.item.handle);
    nextAttempt();
  };
  React.useEffect(() => {
    let alive = true;
    setFailed("");
    for (const candidate of entries ?? (entry ? [entry] : [])) {
      let request = pending.current.get(candidate.item.handle);
      if (!request || request.mount !== candidate.mount) {
        request = {
          mount: candidate.mount,
          promise: candidate.mount.loadComponent!(candidate.item),
        };
        pending.current.set(candidate.item.handle, request);
      }
      void request.promise
        .then((value) => {
          if (alive)
            setLoaded((previous) => {
              if (
                previous.get(candidate.item.handle)?.component === value &&
                previous.get(candidate.item.handle)?.mount === candidate.mount
              )
                return previous;
              return new Map(previous).set(candidate.item.handle, {
                mount: candidate.mount,
                component: value as React.ComponentType<
                  PluginWorkspaceModeProps<React.ReactNode>
                >,
              });
            });
        })
        .catch((error) => {
          if (!alive) return;
          console.warn("Workspace mode component unavailable", error);
          if (candidate.item.handle === entry?.item.handle)
            setFailed(candidate.item.handle);
        });
    }
    return () => {
      alive = false;
    };
  }, [entry?.mount, entry?.item.handle, entries, attempt]);
  if (!entry) return <>{props.defaultLayout}</>;
  const Component =
    loaded.get(entry.item.handle)?.mount === entry.mount
      ? loaded.get(entry.item.handle)!.component
      : undefined;
  const shared = entry.item.content.layout === "shared" && !!renderSharedLayout;
  const zh = props.snapshot.locale.startsWith("zh");
  const fallback = (
    <div className="workspace-mode-status">
      {!shared && props.modeSwitcher}
      <DialogNotice>
        {zh
          ? "无法打开此工作模式。请重试，或切换到其他模式。"
          : "Couldn't open this workspace mode. Retry or select another mode."}
      </DialogNotice>
      <Button onClick={retry}>{zh ? "重试" : "Retry"}</Button>
    </div>
  );
  const renderMode = (viewProps: PluginWorkspaceModeProps<React.ReactNode>) => {
    if (failed === entry.item.handle)
      return shared
        ? viewProps.renderLayout({ sidebar: null, main: fallback })
        : fallback;
    return Component ? (
      <WorkspaceModeBoundary
        key={`${entry.item.handle}:${attempt}`}
        fallback={
          shared
            ? viewProps.renderLayout({ sidebar: null, main: fallback })
            : fallback
        }
      >
        <Component {...viewProps} api={api} />
      </WorkspaceModeBoundary>
    ) : shared ? null : (
      <div className="workspace-mode-status">{props.modeSwitcher}</div>
    );
  };
  return shared ? (
    <WorkspaceModeLayoutFrame renderLayout={renderSharedLayout!}>
      {(layoutProps) => renderMode({ ...props, ...layoutProps })}
    </WorkspaceModeLayoutFrame>
  ) : (
    renderMode(props)
  );
}

class WorkspaceModeBoundary extends React.Component<
  { children: React.ReactNode; fallback: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn("Workspace mode rendering failed", error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
