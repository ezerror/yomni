import { uiDescriptorSlotId } from "@yomni/contracts";
import * as React from "react";
import type {
  PluginSlotItem,
  PluginSlotMount,
  PluginWorkspaceModeProps,
} from "@yomni/contracts";
import { Button } from "@yomni/ui/primitives";
import { ChevronDown } from "@yomni/ui/icons";
import { Menu } from "@yomni/ui/menu";
import {
  YomniBrand,
  YomniWordmark,
  YomniWorkspaceWordmark,
} from "@yomni/ui/yomni-brand";
import { YomniLogo } from "@yomni/ui/yomni-logo";
import { DialogNotice } from "@yomni/ui/dialog";
import { usePanels } from "./features/panels/PanelProvider";
import { usePluginUi } from "./features/plugin-ui/PluginUiProvider";
import { useStableEvent } from "./hooks/useStableEvent";
import type { WorkspaceModeEntry } from "@yomni/contracts/application-ui";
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
        | Record<string, { title?: string; description?: string }>
        | undefined;
      const translated =
        locales?.[locale] ??
        (locale.startsWith("zh") ? locales?.["zh-CN"] : undefined);
      const description = translated?.description || content.description;
      return {
        item,
        mount,
        title: translated?.title || String(content.title || "Workspace"),
        ...(typeof description === "string" && description.trim()
          ? { description: description.trim() }
          : {}),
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
  const project = entries.find(
    (entry) => entry.item.content.conversationSource === "project",
  );
  if (project) {
    entries = entries
      .filter((entry) => !isWorkspaceSection(entry))
      .map((entry) =>
        entry === project
          ? { ...entry, title: "Yomni", description: "" }
          : entry,
      );
    if (entries.length === 1)
      return <YomniBrand className="app-sidebar-logo" />;
    if (active && (isWorkspaceSection(active) || active === project))
      active = entries.find((entry) => entry.item.id === project.item.id);
  }
  const current = active ?? selectWorkspaceMode(entries);
  if (!current) return <YomniBrand className="app-sidebar-logo" />;
  const brandPrefix = /^Yomni(?:\s+|$)/u.exec(current.title)?.[0];
  const modeName = brandPrefix
    ? current.title.slice(brandPrefix.length)
    : current.title;
  const artwork =
    brandPrefix && (modeName === "Code" || modeName === "Bots")
      ? modeName
      : undefined;
  const brand = (
    <span className="workspace-mode-brand">
      <YomniLogo className="workspace-mode-logo" aria-hidden="true" />
      {brandPrefix && (
        <>
          <span className="yomni-visually-hidden">{brandPrefix}</span>
          <YomniWordmark className="yomni-brand-wordmark" aria-hidden="true" />
        </>
      )}
      {modeName && (
        <span
          className={artwork ? "yomni-visually-hidden" : "workspace-mode-name"}
          dir="auto"
        >
          {modeName}
        </span>
      )}
      {artwork && (
        <YomniWorkspaceWordmark
          mode={artwork}
          className="workspace-mode-wordmark"
        />
      )}
    </span>
  );
  if (entries.length < 2) return brand;
  return (
    <Menu
      className="workspace-mode-switch"
      popupClassName="workspace-mode-menu"
      label={`${locale.startsWith("zh") ? "切换工作区" : "Switch workspace"} · ${current.title}`}
      triggerContent={
        <>
          {brand}
          <ChevronDown size={13} aria-hidden="true" />
        </>
      }
      items={entries.map((entry) => ({
        label: entry.title,
        description: entry.description,
        role: "menuitemradio",
        checked: entry.item.id === current.item.id,
        onSelect: () => onSelect(entry.item.id),
      }))}
    />
  );
}

type ModeProps = PluginWorkspaceModeProps<React.ReactNode>;
type ModeLayout =
  import("@yomni/contracts").WorkspaceModeLayout<React.ReactNode>;

export function isWorkspaceSection(entry: WorkspaceModeEntry) {
  const content = entry.item.content;
  return (
    content.layout === "shared" &&
    content.sidebarSection === true &&
    content.conversationSource !== "project"
  );
}

export interface WorkspaceSidebarSection {
  id: string;
  content: React.ReactNode;
}

export function WorkspaceModeRenderer({
  entry,
  entries = [],
  props,
  renderSharedLayout,
  sectionProps,
}: {
  entry?: WorkspaceModeEntry | undefined;
  entries?: readonly WorkspaceModeEntry[];
  props: ModeProps;
  sectionProps?: (entry: WorkspaceModeEntry, active: boolean) => ModeProps;
  renderSharedLayout?: (
    content?: ModeLayout,
    sections?: readonly WorkspaceSidebarSection[],
  ) => React.ReactNode;
}) {
  if (!renderSharedLayout || (entry && entry.item.content.layout !== "shared"))
    return entry ? (
      <ModeController entry={entry} props={props} />
    ) : (
      <>{props.defaultLayout}</>
    );
  const sections =
    sectionProps &&
    entries.some((item) => item.item.content.conversationSource === "project")
      ? entries.filter(isWorkspaceSection)
      : [];
  const activeSection = sections.some(
    (item) => item.item.handle === entry?.item.handle,
  );
  return (
    <WorkspaceModeLayoutFrame
      activeHandle={entry?.item.handle}
      renderLayout={(content, layout) =>
        renderSharedLayout(
          content,
          sections.map((section) => {
            const active = section.item.handle === entry?.item.handle;
            return {
              id: section.item.id,
              content: (
                <ModeController
                  key={section.item.handle}
                  entry={section}
                  shared
                  props={{
                    ...sectionProps!(section, active),
                    defaultLayout: active ? layout.defaultLayout : null,
                    renderLayout: ({ sidebar, main }) => (
                      <>
                        {sidebar}
                        {active && layout.renderLayout({ sidebar: null, main })}
                      </>
                    ),
                  }}
                />
              ),
            };
          }),
        )
      }
    >
      {(layout) =>
        entry && !activeSection ? (
          <ModeController
            entry={entry}
            shared
            props={{ ...props, ...layout }}
          />
        ) : null
      }
    </WorkspaceModeLayoutFrame>
  );
}

function ModeController({
  entry,
  props,
  shared = false,
}: {
  entry: WorkspaceModeEntry;
  props: ModeProps;
  shared?: boolean;
}) {
  const panels = usePanels();
  const { descriptors } = usePluginUi({ select: "binding" });
  const openPanel = useStableEvent(async (id: string, resource?: string) => {
    if (props.section && !props.section.active)
      throw new Error("Inactive workspace section");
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
    if (!entry) return;
    const { item, mount } = entry;
    let request = pending.current.get(item.handle);
    if (!request || request.mount !== mount) {
      request = { mount, promise: mount.loadComponent!(item) };
      pending.current.set(item.handle, request);
    }
    void request.promise
      .then((value) => {
        if (alive)
          setLoaded((previous) => {
            const cached = previous.get(item.handle);
            if (cached?.component === value && cached?.mount === mount)
              return previous;
            return new Map(previous).set(item.handle, {
              mount,
              component: value as React.ComponentType<
                PluginWorkspaceModeProps<React.ReactNode>
              >,
            });
          });
      })
      .catch((error) => {
        if (!alive) return;
        console.warn("Workspace mode component unavailable", error);
        setFailed(item.handle);
      });
    return () => {
      alive = false;
    };
  }, [entry?.mount, entry?.item.handle, attempt]);
  const Component =
    loaded.get(entry.item.handle)?.mount === entry.mount
      ? loaded.get(entry.item.handle)!.component
      : undefined;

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
  const errorView = shared
    ? props.renderLayout({
        sidebar: props.section && !props.section.active ? fallback : null,
        main: fallback,
      })
    : fallback;
  if (failed === entry.item.handle) return errorView;
  if (!Component)
    return shared ? (
      props.defaultLayout
    ) : (
      <div className="workspace-mode-status">{props.modeSwitcher}</div>
    );
  return (
    <WorkspaceModeBoundary
      key={`${entry.item.handle}:${attempt}`}
      fallback={errorView}
    >
      <Component {...props} api={api} />
    </WorkspaceModeBoundary>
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
