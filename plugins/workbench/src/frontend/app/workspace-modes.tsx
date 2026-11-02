import { observePluginChanges } from "../services";
import { applicationPlatform } from "@anypal/plugin-sdk/application";
import * as React from "react";
import { createSlotsApi } from "@anypal/plugin-sdk/slots";
import {
  WORKSPACE_MODE_SLOT,
  type PluginSlotItem,
  type PluginSlotMount,
  type PluginWorkspaceModeProps,
} from "@anypal/contracts";
import { Button, Select } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { loadTrustedComponent } from "../features/plugin-ui/trusted-renderer-module";
import { usePanels } from "../features/panels/PanelProvider";
import { usePluginUi } from "../features/plugin-ui/PluginUiProvider";
import { useStableEvent } from "../features/chat/useStableEvent";

export interface WorkspaceModeEntry {
  readonly item: PluginSlotItem;
  readonly mount: PluginSlotMount;
  readonly title: string;
  readonly order: number;
  readonly isDefault: boolean;
}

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

export function useWorkspaceModes(
  account: string,
  projectId: string,
  locale: string,
) {
  const key = `pal.workspace-mode.v1:${account}`;
  const [saved, setSaved] = React.useState(
    () => localStorage.getItem(key) ?? "",
  );
  const [source, setSource] = React.useState<{
    mount: PluginSlotMount;
    items: readonly PluginSlotItem[];
    locale: string;
  }>();
  const current = React.useRef({ projectId, locale });
  current.current = { projectId, locale };
  React.useEffect(() => {
    let alive = true;
    let mounted: PluginSlotMount | undefined;
    let stop: (() => void) | undefined;
    const api = createSlotsApi(
      (request) =>
        applicationPlatform().ui.slotCall({
          slot: WORKSPACE_MODE_SLOT,
          locale: current.current.locale,
          request,
        }),
      (listener) => observePluginChanges(() => listener()),
      loadTrustedComponent,
    );
    void api
      .mount({
        slot: WORKSPACE_MODE_SLOT,
        context: { locale: current.current.locale },
      })
      .then((mount) => {
        mounted = mount;
        if (!alive) {
          void mount.dispose();
          return;
        }
        stop = mount.subscribe(
          (snapshot) => {
            if (alive)
              setSource({
                mount,
                items: snapshot.contributions,
                locale: String(snapshot.context.locale ?? ""),
              });
          },
          () => {
            if (alive) setSource(undefined);
          },
        );
      })
      .catch((error) => console.warn("Workspace modes unavailable", error));
    return () => {
      alive = false;
      stop?.();
      void mounted?.dispose();
    };
  }, [account]);
  React.useEffect(() => {
    if (source && source.locale !== locale)
      void source.mount
        .update({ context: { locale } })
        .catch((error) =>
          console.warn("Workspace mode locale update failed", error),
        );
  }, [source?.mount, source?.locale, locale]);
  const entries = React.useMemo(
    () =>
      source ? workspaceModeEntries(source.mount, source.items, locale) : [],
    [source, locale],
  );
  const active = selectWorkspaceMode(entries, saved);
  const select = (id: string) => {
    if (!entries.some((entry) => entry.item.id === id)) return;
    localStorage.setItem(key, id);
    setSaved(id);
  };
  return { entries, active, select };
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
    <Select
      label={locale.startsWith("zh") ? "工作模式" : "Workspace mode"}
      value={active?.item.id ?? ""}
      onValueChange={onSelect}
      width="compact"
      className="workspace-mode-switch"
      options={entries.map((entry) => ({
        value: entry.item.id,
        label: entry.title,
      }))}
    />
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
    loaded?.handle === entry.item.handle ? loaded.component : undefined;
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
    <div className="workspace-mode-status" role="status">
      {props.modeSwitcher}
      {zh ? "正在加载…" : "Loading…"}
    </div>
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
