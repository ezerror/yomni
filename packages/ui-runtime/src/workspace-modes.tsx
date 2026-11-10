import * as React from "react";
import type {
  PluginSlotItem,
  PluginSlotMount,
  PluginWorkspaceModeProps,
} from "@anypal/contracts";
import { Button } from "@anypal/ui/primitives";
import { Tabs, TabsList, TabsTrigger, Tooltip } from "@anypal/ui";
import { DialogNotice } from "@anypal/ui/dialog";
import { usePanels } from "./features/panels/PanelProvider";
import { usePluginUi } from "./features/plugin-ui/PluginUiProvider";
import { useStableEvent } from "./hooks/useStableEvent";
import type { WorkspaceModeEntry } from "@anypal/contracts/application-ui";
import { panelIcon } from "./features/panels/panel-icons";
export type {
  WorkspaceModeEntry,
  WorkspaceModes,
} from "@anypal/contracts/application-ui";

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
  props,
}: {
  entry?: WorkspaceModeEntry | undefined;
  props: PluginWorkspaceModeProps<React.ReactNode>;
}) {
  const panels = usePanels();
  const { descriptors } = usePluginUi();
  const openPanel = useStableEvent(async (id: string, resource?: string) => {
    props.api.signal.throwIfAborted();
    const descriptor = descriptors.find(
      (item) =>
        item.id === id &&
        item.owner === entry?.item.owner &&
        item.slot === "pal.ui.panel",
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
  const [loaded, setLoaded] = React.useState<{
    handle: string;
    component: React.ComponentType<PluginWorkspaceModeProps<React.ReactNode>>;
  }>();
  const [failed, setFailed] = React.useState("");
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
  React.useEffect(() => {
    let alive = true;
    setFailed("");
    if (entry)
      void entry.mount.loadComponent!(entry.item)
        .then((value) => {
          if (alive)
            setLoaded({
              handle: entry.item.handle,
              component: value as React.ComponentType<
                PluginWorkspaceModeProps<React.ReactNode>
              >,
            });
        })
        .catch((error) => {
          if (!alive) return;
          console.warn("Workspace mode component unavailable", error);
          setFailed(entry.item.handle);
        });
    return () => {
      alive = false;
    };
  }, [entry?.mount, entry?.item.handle, attempt]);
  if (!entry) return <>{props.defaultLayout}</>;
  const Component =
    loaded && loaded.handle === entry.item.handle
      ? loaded.component
      : undefined;
  const zh = props.snapshot.locale.startsWith("zh");
  const fallback = (
    <div className="workspace-mode-status">
      {props.modeSwitcher}
      <DialogNotice>
        {zh
          ? "无法打开此工作模式。请重试，或切换到其他模式。"
          : "Couldn't open this workspace mode. Retry or select another mode."}
      </DialogNotice>
      <Button onClick={retry}>{zh ? "重试" : "Retry"}</Button>
    </div>
  );
  if (failed === entry.item.handle) return fallback;
  return Component ? (
    <WorkspaceModeBoundary
      key={`${entry.item.handle}:${attempt}`}
      fallback={fallback}
    >
      <Component {...props} api={api} />
    </WorkspaceModeBoundary>
  ) : (
    <div className="workspace-mode-status">{props.modeSwitcher}</div>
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
