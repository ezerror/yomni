import { uiDescriptorSlotId } from "@yomni/contracts";
import { scopedCommands } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type {
  PanelCheckpoint,
  PanelMetadata,
  PanelWorkspaceApi,
  PluginSurfaceApi,
} from "@yomni/contracts";
import { useSidebarPin } from "./use-sidebar-pin";
import { useWorkspacePanels } from "./use-workspace-panels";
import { useTranslation } from "react-i18next";
import { useStableEvent } from "../../hooks/useStableEvent";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  type ContextType,
  type ReactNode,
} from "react";
import { createPreparedPanelSlots } from "./prepared-panel-slots";
import { usePluginBinding } from "../plugin-ui/PluginUiProvider";
import {
  RIGHT_PANEL_COLLAPSE_WIDTH,
  SIDEBAR_COLLAPSE_WIDTH,
  useResponsivePanelVisibility,
} from "./useResponsivePanelVisibility";
import { keysToClose } from "./panel-tab-operations";
import { panelFileKey, panelFileTarget } from "./panel-file-target";
import { responsiveDockLayout } from "./dock-region-resize";
import { parkPanelHost } from "./panel-placement";
import {
  closeTabs,
  focusPane,
  initialDockLayout,
  moveTabToRegion,
  openTab,
  paneForTab,
  paneIds,
  removePane,
  regionForPane,
  resizePaneTree,
  resizeSplit,
  reorderTab,
  selectTab,
  showRegion,
  splitTab,
  splitPaneTree,
  type DockNode,
  type DockRegion,
  type SplitAxis,
} from "./dock-layout";

export interface PanelTab {
  instance?: string;
  projectId?: string;
  restored?: boolean;
  checkpoint?: PanelCheckpoint;
  contentTitle?: string | undefined;
  icon?: string | undefined;
  dirty?: boolean;
  nativeSurfaceId?: string;
  scope?: "project" | "conversation";
  childSessionId?: string;
  local?: boolean;
  transient?: boolean;
  mainOnly?: boolean;
  /** Ephemeral failure handler for a panel opened in the main tab strip. */
  onOpenFailure?: ((cause: unknown) => void) | undefined;
  expandWhenNarrow?: boolean;
  stageId?: string;
  key: string;
  id: string;
  resource?: string;
  title: string;
  sessionId: string;
  frontend: boolean;
}
interface MainPanelTab {
  readonly id: string;
  readonly workspaceKey: string;
  readonly tab: PanelTab;
}
type PanelDestination = DockRegion | "main";
type MainPanelOptions = Pick<PanelTab, "transient" | "mainOnly" | "onOpenFailure">;
type OpenPanelEvent = Parameters<Parameters<PluginSurfaceApi["onOpenPanel"]>[0]>[0];
// A pinned view keeps its owner, but selection and toolbar actions must still
// follow every foreground conversation in the same commit.
const followSelection = () => true;
const defaultPanels = {
  stageTargets: new Map<string, HTMLElement>(),
  setStageTarget: (_id: string, _element: HTMLElement | null) => {},
  tabs: [] as PanelTab[],
  workspaceKey: "",
  restoredLayout: 0,
  canPinSidebar: false,
  pinnedSidebarTitle: undefined as string | undefined,
  toggleSidebarPin: () => {},
  needsDock: (_sessionId: string): boolean => false,
  sessionId: "",
  preparedSlots: createPreparedPanelSlots(),
  prepareLayout: (_id: string, _opening?: boolean): (() => void) | undefined => undefined,
  retained: [] as { workspaceKey: string; tab: PanelTab }[],
  mainPanels: [] as readonly MainPanelTab[],
  activeMainPanel: "",
  mainPanelTree: undefined as DockNode | undefined,
  resizeMainSplit: (_id: string, _ratio: number) => {},
  selectMainPanel: (_id: string) => {},
  closeMainPanel: (_id: string) => {},
  detachPanel: (_instance: string) => {},
  returnMainPanel: (_id: string) => {},
  canDetachPanel: (_tab: PanelTab): boolean => false,
  panelState: (_workspace: string, _key: string, _prepared?: PanelTab): PanelWorkspaceApi => ({
    updateMetadata() {},
    saveState() {},
  }),
  panelBound: (_instance: string) => () => {},
  layout: initialDockLayout(),
  geometry: (
    _value: Pick<
      import("./dock-layout").DockLayout,
      "rightRatio" | "bottomRatio" | "expandedRegion" | "expandedPane"
    >,
  ) => {},
  active: "",
  visible: false,
  canSplitRightRegion: true,
  setCanSplitRightRegion: (_canSplit: boolean) => {},
  rightAutoHidden: false,
  rightNarrowExpanded: false,
  toggle: () => {},
  showLauncher: () => {},
  select: (_key: string) => {},
  close: (_key: string) => {},
  openLocal: (_tab: Pick<PanelTab, "id" | "key" | "title" | "sessionId" | "resource" | "transient" | "expandWhenNarrow">): boolean => false,
  renderLocal: (_tab: PanelTab, _visible: boolean): React.ReactNode => null,
  closeSide: (_key: string, _side: "left" | "right") => {},
  moveToRegion: (_key: string, _region: DockRegion) => {},
  reorder: (_key: string, _target: string, _edge: "before" | "after") => {},
  split: (_key: string, _axis: SplitAxis) => {},
  resizeSplit: (_id: string, _ratio: number) => {},
  toggleRegion: (_region: DockRegion) => {},
  showRegion: (_region: DockRegion) => {},
  focusPane: (_pane: string) => {},
  open: (
    _id: string,
    _title: string,
    _resource?: string,
    _nativeSurfaceId?: string,
    _region?: DockRegion,
  ) => {},
  openWeb: (_url: string, _title: string): boolean => false,
  openMain: (_id: string, _title: string, _resource?: string, _workspacePath?: string, _options?: MainPanelOptions) => {},
  openFile: (
    _path: string,
    _title: string,
    _location?: {
      line?: number;
      column?: number;
      endLine?: number;
      endColumn?: number;
    },
  ): boolean => false,
};
const Context = createContext(defaultPanels);
const PanelReader = createContext(() => defaultPanels);
export const usePanels = () => useContext(Context);

/** For event handlers only. Rendering a layout still requires usePanels(). */
export const usePanelReader = () => useContext(PanelReader);

function PanelScope({ value, children }: { value: typeof defaultPanels; children: ReactNode }) {
  const read = useStableEvent(() => value);
  return (
    <PanelReader.Provider value={read}>
      <Context.Provider value={value}>{children}</Context.Provider>
    </PanelReader.Provider>
  );
}

/** A parked conversation must not follow another conversation's dock layout. */
export function RetainedPanelScope({ active, sessionId, opening = false, children }: {
  opening?: boolean;
  active: boolean;
  sessionId?: string | undefined;
  children: ReactNode;
}) {
  // Dock publication may precede React visibility effects. Only deliver the
  // selected layout to the pane that owns it during that frame.
  const panels = usePanels();
  const selected = sessionId && panels.sessionId ? sessionId === panels.sessionId : active;
  const last = useRef(panels);
  const prepare = panels.prepareLayout;
  // Do not restart an existing layout read when a staged pane is promoted.
  const foreground = useRef(opening);
  useLayoutEffect(() => {
    if (sessionId && !selected) return prepare(sessionId, foreground.current);
  }, [sessionId, selected, prepare]);
  useLayoutEffect(() => {
    if (selected) last.current = panels;
  }, [selected, panels]);
  return <PanelScope value={selected ? panels : last.current}>{children}</PanelScope>;
}

export function PanelProvider({
  children,
  ensureSession,
  shellWidth = Infinity,
  sidebarVisible = true,
  accountKey = "",
  sessionId: selectedSession,
  conversationTitle,
  adoptedDraftSessionId,
  renderLocal,
  beforeCloseLocal,
  mainPanelsEnabled = false,
  mainPanelResetKey,
  navigateToPanelOrigin,
}: {
  ensureSession: () => Promise<void>;
  children: React.ReactNode;
  shellWidth?: number;
  sidebarVisible?: boolean;
  accountKey?: string;
  conversationTitle?: (session: string) => string | undefined;
  /** Optional foreground selection when the enclosing directory updates later. */
  sessionId?: string;
  adoptedDraftSessionId?: string | undefined;
  renderLocal?: (tab: PanelTab, visible: boolean) => React.ReactNode;
  beforeCloseLocal?: (tab: PanelTab) => Promise<boolean>;
  mainPanelsEnabled?: boolean;
  mainPanelResetKey?: string;
  navigateToPanelOrigin?: (origin: {
    projectId: string;
    sessionId: string;
  }) => Promise<boolean>;
}): React.JSX.Element {
  const platform = useApplicationPlatform();
  const { descriptors, sessionId: boundSession, projectId, actions } = usePluginBinding();
  const sessionId = selectedSession ?? boundSession;
  const pageScope = useStableEvent(
    (value: { requestId: string; projectId: string }) => {
      void platform.surfaces
        .resolvePageScope(
          value.requestId,
          value.projectId === projectId ? sessionId : "",
        )
        .catch(() => {});
    },
  );
  useEffect(() => platform.surfaces.onPageScope(pageScope), [pageScope]);
  const { i18n } = useTranslation("core");
  const fileOpenError = i18n.language.startsWith("zh")
    ? "无法打开文件，请检查文件查看器是否可用。"
    : "Could not open file. Check that a file viewer is available.";
  const pending = useRef<
    | {
        id: string;
        title: string;
        resource?: string;
        region?: PanelDestination;
        workspacePath?: string;
        options?: MainPanelOptions;
      }
    | undefined
  >(undefined);
  const pendingPanelEvents = useRef<{
    id: string;
    sessionId: string;
    projectId?: string | undefined;
    title?: string | undefined;
    resource?: string | undefined;
    nativeSurfaceId?: string | undefined;
    workspacePath?: string | undefined;
    signal?: AbortSignal | undefined;
  }[]>([]);
  const [launchError, setLaunchError] = useState("");
  const [detached, setDetached] = useState<readonly string[]>([]);
  const [mainSplitTrees, setMainSplitTrees] = useState<readonly DockNode[]>([]);
  const mainPlacement = useMemo(() => ({ ids: detached, splits: mainSplitTrees }), [detached, mainSplitTrees]);
  const restoreMain = useStableEvent(({ ids, splits }: typeof mainPlacement) => {
    if (!mainPanelsEnabled) return;
    setDetached((current) => [...current, ...ids]);
    if (splits.length) setMainSplitTrees((current) => [...current, ...splits]);
  });
  const { source: pin, toggle: toggleSidebarPin, redirect } = useSidebarPin(
    { account: accountKey, project: projectId, session: sessionId },
    conversationTitle,
  );
  const workspace = useWorkspacePanels(
    projectId,
    pin?.session ?? sessionId,
    accountKey,
    adoptedDraftSessionId,
    mainPlacement,
    restoreMain,
  );
  const { tabs, setTabs, layout: preferredLayout, setLayout } = workspace;
  const pinnedSidebarTitle = pin ? conversationTitle?.(pin.session) : undefined;
  const canPinSidebar = !!sessionId && !!projectId && conversationTitle?.(sessionId) !== undefined &&
    !!tabs.length && preferredLayout.visible.right && !preferredLayout.visible.bottom &&
    tabs.every(tab => {
      const pane = paneForTab(preferredLayout, tab.key);
      return !!pane && regionForPane(preferredLayout, pane) === "right" &&
        !tab.stageId && !tab.childSessionId && !tab.local && !tab.mainOnly &&
        (tab.scope === "project" || tab.sessionId === (pin?.session ?? sessionId));
    });
  useLayoutEffect(() => {
    if (pin && !canPinSidebar) toggleSidebarPin();
  }, [pin, canPinSidebar, toggleSidebarPin]);
  const [requestedMainPanel, setMainPanel] = useState("");
  const mainPanels = useMemo(() => detached.flatMap((id) => {
    const entry = workspace.retained.find(({ tab }) => tab.instance === id);
    return entry ? [{ id, ...entry }] : [];
  }), [detached, workspace.retained]);
  const activeMainPanel =
    mainPanelsEnabled && mainPanels.some(({ id }) => id === requestedMainPanel)
      ? requestedMainPanel
      : "";
  const mainPanelTree = mainSplitTrees.find((tree) => paneIds(tree).includes(activeMainPanel));
  useLayoutEffect(() => {
    setMainPanel("");
  }, [accountKey, workspace.workspaceKey, mainPanelResetKey]);
  useLayoutEffect(() => {
    setDetached([]);
    setMainSplitTrees([]);
  }, [accountKey]);
  const dockLayout = useMemo(
    () =>
      closeTabs(
        preferredLayout,
        tabs.flatMap((tab) =>
          tab.instance && detached.includes(tab.instance) ? [tab.key] : [],
        ),
      ),
    [preferredLayout, tabs, detached],
  );
  const [canSplitRightRegion, setCanSplitRightRegion] = useState(true);
  const panelState = (scope: string, key: string, prepared?: PanelTab): PanelWorkspaceApi => {
    const instance = workspace.instance(scope, key) ?? prepared?.instance;
    return {
      get restored() {
        // The matching workspace record is only installed upon selection.
        if (prepared && !workspace.instance(scope, key)) return prepared.checkpoint;
        return workspace.instance(scope, key) === instance
          ? workspace.checkpoint(scope, key)
          : undefined;
      },
      updateMetadata(value: PanelMetadata) {
        workspace.update(scope, key, instance, (tab) => {
          const contentTitle =
            typeof value.title === "string"
              ? value.title.trim().slice(0, 200)
              : undefined;
          const icon =
            typeof value.icon === "string" &&
            /^(https?:|data:image\/)/i.test(value.icon) &&
            value.icon.length < 200000
              ? value.icon
              : undefined;
          const dirty = value.dirty === true;
          return tab.contentTitle === contentTitle &&
            tab.icon === icon &&
            tab.dirty === dirty
            ? tab
            : { ...tab, contentTitle, icon, dirty };
        });
      },
      saveState(value: PanelCheckpoint) {
        if (!Number.isInteger(value.version) || value.version < 1) return;
        const json = JSON.stringify(value);
        workspace.update(scope, key, instance, (tab) =>
          JSON.stringify(tab.checkpoint) === json
            ? tab
            : { ...tab, checkpoint: JSON.parse(json) },
        );
      },
    };
  };
  const rightConstrained = shellWidth <= SIDEBAR_COLLAPSE_WIDTH ||
    (sidebarVisible && shellWidth <= RIGHT_PANEL_COLLAPSE_WIDTH);
  const { visible: rightVisible, reveal: revealRight } =
    useResponsivePanelVisibility(
      dockLayout.visible.right,
      rightConstrained,
    );
  const narrowPane = dockLayout.focusedPane;
  const rightNarrowExpanded = rightConstrained && rightVisible &&
    regionForPane(dockLayout, narrowPane) === "right" &&
    tabs.some((tab) => tab.expandWhenNarrow && tab.key === dockLayout.activeTabs[narrowPane]);
  const layout = useMemo(
    () =>
      responsiveDockLayout(
        rightNarrowExpanded
          ? { ...dockLayout, expandedPane: narrowPane, expandedRegion: null }
          : dockLayout,
        { canSplit: canSplitRightRegion, rightVisible },
      ),
    [dockLayout, canSplitRightRegion, rightVisible, rightNarrowExpanded, narrowPane],
  );
  const toggleRight = useStableEvent(() => {
    revealRight();
    setLayout((current) => {
      if (!layout.visible.right && !canSplitRightRegion)
        return showRegion(current, "right");
      return {
        ...current,
        visible: { ...current.visible, right: !layout.visible.right },
      };
    });
  });
  const revealTab = useStableEvent((key: string) => {
    const pane = paneForTab(preferredLayout, key);
    if (!pane || regionForPane(preferredLayout, pane) === "right")
      revealRight();
  });
  useEffect(() => {
    let alive = true;
    const handler = (event: Event) => {
      const id = (event as CustomEvent<{ sessionId: string }>).detail.sessionId;
      if (redirect(() => window.dispatchEvent(new CustomEvent("yomni.open-child", { detail: { sessionId: id } })))) return;
      void actions
        .resolveChildPanel(id, sessionId)
        .then((result) => {
          if (!alive || !result) return;
          const child = result;
          const key = `child:${child.id}`;
          setTabs((current) =>
            current.some((tab) => tab.key === key)
              ? current
              : [
                  ...current,
                  {
                    key,
                    id: "host.child-conversation",
                    title: child.title,
                    sessionId,
                    childSessionId: child.id,
                    frontend: false,
                  },
                ],
          );
          revealRight();
          setLayout((current) =>
            moveTabToRegion(openTab(current, key), key, "right"),
          );
        })
        .catch((cause) => {
          if (alive) setLaunchError(String(cause));
        });
    };
    window.addEventListener("yomni.open-child", handler);
    return () => {
      alive = false;
      window.removeEventListener("yomni.open-child", handler);
    };
  }, [sessionId, actions, redirect, setTabs, setLayout]);
  useEffect(() => {
    const openHostPanel = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; title: string }>)
        .detail;
      if (!detail || !/^yomni\.[a-z0-9.-]+$/.test(detail.id)) return;
      if (redirect(() => window.dispatchEvent(new CustomEvent("yomni.host-panel-open", { detail })))) return;
      const key = JSON.stringify(["host.injected", detail.id]);
      setTabs((current) =>
        current.some((tab) => tab.key === key)
          ? current
          : [
              ...current,
              {
                key,
                id: "host.injected",
                resource: detail.id,
                title: detail.title,
                sessionId: "",
                frontend: false,
              },
            ],
      );
      revealRight();
      setLayout((current) =>
        moveTabToRegion(openTab(current, key), key, "right"),
      );
    };
    const closeHostPanel = (event: Event) => {
      const id = (event as CustomEvent<{ id: string }>).detail?.id;
      if (!id) return;
      const key = JSON.stringify(["host.injected", id]);
      setTabs((current) => current.filter((tab) => tab.key !== key));
      setLayout((current) => closeTabs(current, [key]));
    };
    window.addEventListener("yomni.host-panel-open", openHostPanel);
    window.addEventListener("yomni.host-panel-close", closeHostPanel);
    return () => {
      window.removeEventListener("yomni.host-panel-open", openHostPanel);
      window.removeEventListener("yomni.host-panel-close", closeHostPanel);
    };
  }, [setTabs, setLayout, redirect]);
  const [stageTargets, setStageTargets] = useState(
    new Map<string, HTMLElement>(),
  );
  const setStageTarget = useCallback(
    (id: string, element: HTMLElement | null) => {
      setStageTargets((current) => {
        if (current.get(id) === element || (!element && !current.has(id)))
          return current;
        const next = new Map(current);
        if (element) next.set(id, element);
        else next.delete(id);
        return next;
      });
    },
    [],
  );
  const available = tabs;
  const removeMainPanes = (instances: ReadonlySet<string>) => {
    setMainSplitTrees((current) => current.flatMap((tree) => {
      const remaining = [...instances].reduce<DockNode | null>(
        (node, id) => node && removePane(node, id),
        tree,
      );
      return remaining?.kind === "split" ? [remaining] : [];
    }));
    setDetached((current) => current.filter((id) => !instances.has(id)));
    setMainPanel((current) => instances.has(current)
      ? (paneIds(mainPanelTree ?? null).find((id) => !instances.has(id)) ?? "")
      : current);
  };
  const closingLocal = useRef(new Set<string>());
  const boundPanels = useRef(new Map<string, number>());
  const panelBound = useStableEvent((instance: string) => {
    const live = boundPanels.current;
    live.set(instance, (live.get(instance) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = live.get(instance) ?? 0;
      if (count <= 1) live.delete(instance);
      else live.set(instance, count - 1);
    };
  });
  const closeKeys = useStableEvent((keys: Set<string>, owner = workspace.workspaceKey) => {
    if (keys.size === 0) return;
    const owned = workspace.retained.flatMap(({ workspaceKey, tab }) =>
      workspaceKey === owner && keys.has(tab.key) ? [tab] : [],
    );
    const close = (closed: ReadonlySet<string>) => {
      const instances = new Set(
        owned.flatMap((tab) =>
          tab.instance && closed.has(tab.key) ? [tab.instance] : [],
        ),
      );
      workspace.close(owner, closed);
      removeMainPanes(instances);
    };
    const guarded = owned.filter((tab) => tab.local && beforeCloseLocal);
    for (const tab of guarded) keys.delete(tab.key);
    for (const tab of owned) {
      const bound = tab.instance && boundPanels.current.delete(tab.instance);
      if (!bound && tab.restored && tab.checkpoint?.reconnect && keys.has(tab.key)) {
        // A restored header can be closed before its contribution has mounted.
        // Acquire and immediately release the same reference-counted lease.
        // The host refuses a fresh launch for a reconnect-only request.
        void platform.ui.hostPanelOpen({
          id: tab.id, sessionId: tab.sessionId, locale: i18n.language, reconnectOnly: true,
          ...(tab.resource ? { resource: tab.resource } : {}),
        }).then(({ token }) => platform.ui.hostPanelCall(token, "close"))
          .catch(() => console.warn("Could not release the parked terminal panel"));
      }
      if (keys.has(tab.key) && tab.nativeSurfaceId)
        void platform.surfaces.close(tab.nativeSurfaceId).catch(() => {});
    }
    if (keys.size) close(keys);
    void (async () => {
      for (const tab of guarded) {
        if (closingLocal.current.has(tab.key)) continue;
        closingLocal.current.add(tab.key);
        try {
          if (await beforeCloseLocal!(tab)) close(new Set([tab.key]));
        } catch (error) {
          setLaunchError(String(error));
        } finally {
          closingLocal.current.delete(tab.key);
        }
      }
    })();
  });
  const canDetachPanel = useCallback((tab: PanelTab) => {
    const pane = paneForTab(layout, tab.key);
    return (
      mainPanelsEnabled &&
      !!tab.instance &&
      !!pane &&
      regionForPane(layout, pane) === "right" &&
      !tab.stageId &&
      descriptors.some(
        (item) => item.id === tab.id &&
          uiDescriptorSlotId(item) === "yomni.app-conversations.panels",
      )
    );
  }, [layout, mainPanelsEnabled, descriptors]);
  const detachPanel = useStableEvent((instance: string) => {
    const tab = tabs.find((item) => item.instance === instance);
    if (!tab || !canDetachPanel(tab)) return;
    parkPanelHost(instance);
    setDetached((current) =>
      current.includes(instance) ? current : [...current, instance],
    );
    setMainPanel(instance);
  });
  const returning = useRef(new Set<string>());
  const returnMainPanel = useStableEvent(async (id: string) => {
    const entry = mainPanels.find((item) => item.id === id);
    if (!entry || entry.tab.mainOnly || !mainPanelsEnabled || returning.current.has(id)) return;
    returning.current.add(id);
    try {
      const origin = workspace.origin(entry.workspaceKey);
      if (
        entry.workspaceKey !== workspace.workspaceKey &&
        (!origin || !(await navigateToPanelOrigin?.(origin)))
      )
        return;
      if (!workspace.restoreDockTab(entry.workspaceKey, entry.tab.key)) return;
      parkPanelHost(id);
      revealRight();
      removeMainPanes(new Set([id]));
    } catch (error) {
      console.warn("Panel could not return to its workspace", error);
      setLaunchError(
        i18n.language.startsWith("zh")
          ? "无法打开原对话，面板仍在主标签栏。"
          : "Could not open the original conversation. The panel is still in the main tabs.",
      );
    } finally {
      returning.current.delete(id);
    }
  });
  const openLocal = useStableEvent((tab: Pick<PanelTab, "id" | "key" | "title" | "sessionId" | "resource" | "transient" | "expandWhenNarrow">) => {
    if (!sessionId || tab.sessionId !== sessionId || !renderLocal) return false;
    if (redirect(() => openLocal(tab))) return true;
    setTabs((current) => current.some((item) => item.key === tab.key)
      ? current
      : [...current, { ...tab, projectId, frontend: false, local: true }]);
    revealRight();
    setLayout((current) => moveTabToRegion(openTab(current, tab.key), tab.key, "right"));
    return true;
  });
  const open = useStableEvent(
    (
      id: string,
      title: string,
      resource?: string,
      nativeSurfaceId?: string,
      region?: PanelDestination,
      workspacePath?: string,
      options?: MainPanelOptions,
      origin?: typeof pin,
    ) => {
      const fromPinnedPanel = !!pin && pin === origin;
      const targetSession = fromPinnedPanel ? pin.session : sessionId;
      const descriptor = descriptors.find(
        (item) =>
          item.id === id &&
          uiDescriptorSlotId(item) === "yomni.app-conversations.panels",
      );
      if (!descriptor) return;
      if (region === "main" && (!mainPanelsEnabled || descriptor.stageId)) return;
      if (!fromPinnedPanel && redirect(() => open(id, title, resource, nativeSurfaceId, region, workspacePath, options))) return;
      if (
        descriptor.stageId &&
        !descriptors.some(
          (item) =>
            item.id === descriptor.stageId &&
            item.owner === descriptor.owner &&
            item.stage?.embedded,
        )
      )
        return;
      if (!targetSession && !descriptor.stageId && descriptor.scope !== "project") {
        if (pending.current) return;
        pending.current = {
          id,
          title,
          ...(resource ? { resource } : {}),
          ...(region ? { region } : {}),
          ...(workspacePath ? { workspacePath } : {}),
          ...(options ? { options } : {}),
        };
        void ensureSession().catch((e) => {
          pending.current = undefined;
          setLaunchError(String(e));
        });
        return;
      }
      const target = descriptor.accepts === "file" ? panelFileTarget(resource) : undefined;
      const fileKey = target && panelFileKey(target.path, workspacePath);
      const match = fileKey && tabs.find((tab) => {
        const openTarget = tab.id === id && tab.sessionId === targetSession
          ? panelFileTarget(tab.resource)
          : undefined;
        return (
          openTarget && panelFileKey(openTarget.path, workspacePath) === fileKey
        );
      });
      const key = match
        ? match.key
        : fileKey
          ? JSON.stringify([id, "file", targetSession, fileKey])
          : JSON.stringify([id, resource ?? ""]);
      const main = mainPanelsEnabled
        ? mainPanels.find((entry) =>
            entry.workspaceKey === workspace.workspaceKey && entry.tab.key === key,
          )
        : undefined;
      const instance =
        tabs.find((tab) => tab.key === key)?.instance ?? crypto.randomUUID();
      setTabs((current) =>
        current.some((tab) => tab.key === key)
          ? current.map((tab) =>
              tab.key === key
                ? {
                    ...tab,
                    title,
                    ...(resource && (target?.located || target?.navigationId)
                      ? { resource }
                      : {}),
                    // An explicit open request admits a previously restored tab again.
                    restored: false,
                    frontend: Boolean(descriptor.frontend),
                    ...(options?.mainOnly ? {
                      mainOnly: true,
                      transient: true,
                      onOpenFailure: options.onOpenFailure,
                    } : {}),
                    ...(nativeSurfaceId ? { nativeSurfaceId } : {}),
                  }
                : tab,
            )
          : [
              ...current,
              {
                instance,
                key,
                id,
                title,
                sessionId: targetSession,
                projectId,
                frontend: Boolean(descriptor.frontend),
                ...(options?.transient || options?.mainOnly ? { transient: true } : {}),
                ...(options?.mainOnly ? { mainOnly: true, onOpenFailure: options.onOpenFailure } : {}),
                ...(nativeSurfaceId ? { nativeSurfaceId } : {}),
                ...(descriptor.scope
                  ? {
                      scope:
                        descriptor.accepts === "file" && resource
                          ? ("conversation" as const)
                          : descriptor.scope,
                    }
                  : {}),
                ...(descriptor.stageId ? { stageId: descriptor.stageId } : {}),
                ...(resource ? { resource } : {}),
              },
            ],
      );
      if (region === "main") {
        // Record the panel's home without opening the right dock.
        if (!options?.mainOnly) {
          setLayout((current) =>
            paneForTab(current, key)
              ? current
              : {
                  ...moveTabToRegion(openTab(current, key), key, "right"),
                  visible: current.visible,
                },
          );
        }
        parkPanelHost(instance);
        setDetached((current) =>
          current.includes(instance) ? current : [...current, instance],
        );
        setMainPanel(instance);
        return;
      }
      if (main) {
        setMainPanel(main.id);
        return;
      }
      if (region === "right") revealRight();
      else if (!region) revealTab(key);
      setLayout((current) =>
        region
          ? moveTabToRegion(
              openTab(showRegion(current, region), key),
              key,
              region,
            )
          : openTab(current, key),
      );
    },
  );
  useEffect(() => {
    const removed = tabs
      .filter(
        (tab) =>
          tab.stageId &&
          !descriptors.some(
            (item) => item.id === tab.id && item.stageId === tab.stageId,
          ),
      )
      .map((tab) => tab.key);
    if (removed.length) setLayout((current) => closeTabs(current, removed));
    if (removed.length)
      setTabs((current) =>
        current.filter(
          (tab) =>
            !tab.stageId ||
            descriptors.some(
              (item) => item.id === tab.id && item.stageId === tab.stageId,
            ),
        ),
      );
  }, [descriptors]);
  useEffect(() => {
    if (
      sessionId &&
      pending.current &&
      descriptors.some((item) => item.id === pending.current!.id)
    ) {
      const next = pending.current;
      pending.current = undefined;
      open(next.id, next.title, next.resource, undefined, next.region, next.workspacePath, next.options);
    }
  }, [sessionId, descriptors]);
  const flushPanelEvents = useStableEvent(() => {
    const queued = pendingPanelEvents.current;
    pendingPanelEvents.current = [];
    for (const value of queued) {
      if (value.signal?.aborted) continue;
      if (value.sessionId !== sessionId || (value.projectId && value.projectId !== projectId)) {
        if (value.signal) pendingPanelEvents.current.push(value);
        continue;
      }
      const descriptor = descriptors.find((item) =>
        item.id === value.id && uiDescriptorSlotId(item) === "yomni.app-conversations.panels");
      if (!descriptor) {
        pendingPanelEvents.current.push(value);
        continue;
      }
      open(
        value.id,
        value.title ?? descriptor.launcher?.title ?? value.id,
        value.resource,
        value.nativeSurfaceId,
        undefined,
        value.workspacePath,
      );
    }
  });
  useEffect(() => {
    flushPanelEvents();
  }, [sessionId, descriptors, projectId, flushPanelEvents]);
  const placeSplit = useStableEvent((value: OpenPanelEvent) => {
    const { split, resource } = value;
    if (!split || !resource) return false;
    const matchesSource = (tab: PanelTab) =>
      tab.id === value.id && tab.sessionId === value.sessionId &&
      (!value.projectId || tab.projectId === value.projectId) &&
      (tab.resource ?? "") === (split.resource ?? "");
    const main = mainPanels.find(({ tab }) => matchesSource(tab));
    const source = main?.tab ?? tabs.find(matchesSource);
    if (!source?.instance || source.stageId || source.local) return false;
    if (main ? !mainPanelsEnabled : value.sessionId !== (pin?.session ?? sessionId)) return false;
    const target: PanelTab = {
      instance: crypto.randomUUID(),
      key: JSON.stringify([value.id, resource]),
      id: value.id,
      title: value.title,
      sessionId: value.sessionId,
      ...(source.projectId !== undefined ? { projectId: source.projectId } : {}),
      ...(source.scope !== undefined ? { scope: source.scope } : {}),
      frontend: source.frontend,
      resource,
      ...(source.mainOnly ? { mainOnly: true, transient: true } : {}),
    };
    if (!workspace.insertBeside(main?.workspaceKey ?? workspace.workspaceKey, source, target, split.axis, Boolean(main)))
      return false;
    if (main && target.instance) {
      const child = target.instance;
      setDetached((current) => [...current, child]);
      setMainSplitTrees((current) => {
        const group = current.find((tree) => paneIds(tree).includes(main.id));
        const tree = splitPaneTree(group ?? { kind: "pane", id: main.id }, main.id, split.axis, child);
        return [...current.filter((item) => item !== group), tree];
      });
      setMainPanel(child);
    } else if (regionForPane(preferredLayout, paneForTab(preferredLayout, source.key) ?? "") === "right") {
      revealRight();
    }
    return true;
  });
  useEffect(
    () =>
      platform.surfaces.onOpenPanel((value) => {
        if (value.split) {
          const resolve = platform.surfaces.resolvePanelPlacement;
          if (!resolve) return;
          void resolve(value.split.requestId, placeSplit(value)).catch(() => {});
          return;
        }
        if (value.projectId && value.projectId !== projectId) return;
        if (value.sessionId !== sessionId) {
          // Only the native surface event can address the retained source.
          // DOM navigation requests still require the foreground session.
          if (pin && value.sessionId === pin.session)
            open(value.id, value.title, value.resource, value.nativeSurfaceId, undefined, value.workspacePath, undefined, pin);
          return;
        }
        if (value.sessionId) {
          pendingPanelEvents.current.push({ ...value, sessionId: value.sessionId });
          flushPanelEvents();
        } else {
          open(
            value.id,
            value.title,
            value.resource,
            value.nativeSurfaceId,
            undefined,
            value.workspacePath,
          );
        }
      }),
    [sessionId, projectId, pin, open, flushPanelEvents, placeSplit, platform.surfaces],
  );
  useEffect(() => {
    const handler = (event: Event) => {
      const target = (
        event as CustomEvent<{
          id: string;
          resource?: string;
          sessionId: string;
          signal?: AbortSignal;
        }>
      ).detail;
      pendingPanelEvents.current.push(target);
      flushPanelEvents();
    };
    window.addEventListener("yomni.notification-panel", handler);
    return () =>
      window.removeEventListener("yomni.notification-panel", handler);
  }, [flushPanelEvents]);
  const closePanelEvent = useStableEvent((value: {
    id: string;
    sessionId: string;
    resource?: string;
  }) => {
    const key = JSON.stringify([value.id, value.resource ?? ""]);
    const origins = new Set(workspace.retained.flatMap(({ workspaceKey, tab }) =>
      tab.sessionId === value.sessionId && tab.key === key ? [workspaceKey] : []));
    for (const origin of origins) closeKeys(new Set([key]), origin);
  });
  useEffect(
    () => platform.surfaces.onClosePanel(closePanelEvent),
    [platform.surfaces, closePanelEvent],
  );
  const value = useMemo<ContextType<typeof Context>>(
    () => ({
      stageTargets,
      setStageTarget,
      tabs: available,
      workspaceKey: workspace.workspaceKey,
      restoredLayout: workspace.restoredLayout,
      needsDock: pin ? followSelection : workspace.needsDock,
      sessionId,
      canPinSidebar, pinnedSidebarTitle, toggleSidebarPin,
      prepareLayout: pin ? defaultPanels.prepareLayout : workspace.prepareLayout,
      preparedSlots: workspace.preparedSlots,
      retained: workspace.retained,
      mainPanels,
      activeMainPanel,
      mainPanelTree,
      resizeMainSplit: (id, ratio) => setMainSplitTrees((current) =>
        current.map((tree) => resizePaneTree(tree, id, ratio))),
      selectMainPanel: (id) => {
        if (requestedMainPanel && id !== requestedMainPanel &&
          !paneIds(mainPanelTree ?? null).includes(id))
          parkPanelHost(requestedMainPanel);
        setMainPanel(id);
      },
      closeMainPanel: (id) => {
        const entry = mainPanels.find((item) => item.id === id);
        if (entry) closeKeys(new Set([entry.tab.key]), entry.workspaceKey);
      },
      canDetachPanel,
      detachPanel,
      returnMainPanel,
      panelState,
      panelBound,
      geometry: (value) => setLayout((current) => ({ ...current, ...value })),
      layout,
      visible: layout.visible.right || layout.visible.bottom,
      canSplitRightRegion,
      setCanSplitRightRegion,
      rightAutoHidden: preferredLayout.visible.right && !layout.visible.right,
      rightNarrowExpanded,
      toggle: toggleRight,
      toggleRegion: (region) => {
        if (region === "right") {
          toggleRight();
          return;
        }
        setLayout((current) => ({
          ...current,
          visible: { ...current.visible, [region]: !layout.visible[region] },
        }));
      },
      showRegion: (region) => {
        if (region === "right") revealRight();
        setLayout((current) => showRegion(current, region));
      },
      focusPane: (pane) => {
        if (regionForPane(layout, pane) === "right") revealRight();
        setLayout((current) => focusPane(current, pane));
      },
      showLauncher: () => {
        revealRight();
        setLayout((current) => showRegion(current, "right"));
      },
      active: layout.activeTabs[layout.focusedPane] ?? "",
      select: (key) => {
        revealTab(key);
        setLayout((current) => selectTab(current, key));
      },
      open,
      openMain: (id, title, resource, workspacePath, options) => {
        open(id, title, resource, undefined, "main", workspacePath, options);
      },
      openLocal,
      renderLocal: renderLocal ?? (() => null),
      close: (key) => closeKeys(new Set([key])),
      closeSide: (key, side) => {
        const pane = paneForTab(layout, key);
        if (pane)
          closeKeys(keysToClose(layout.paneTabs[pane] ?? [], key, side));
      },
      reorder: (key, target, edge) => {
        setLayout((current) => reorderTab(current, key, target, edge));
      },
      moveToRegion: (key, region) => {
        if (region === "right") revealRight();
        setLayout((current) => moveTabToRegion(current, key, region));
      },
      split: (key, axis) =>
        setLayout((current) =>
          splitTab(current, key, axis, crypto.randomUUID()),
        ),
      resizeSplit: (id, ratio) =>
        setLayout((current) => resizeSplit(current, id, ratio)),
      openWeb: (url, _title) => {
        void scopedCommands(projectId, sessionId, platform)
          .execute({
            id: "yomni.host.browser.open",
            input: { url },
            locale: i18n.language,
          })
          .catch(() =>
            setLaunchError(
              i18n.language.startsWith("zh")
                ? "无法打开网页"
                : "Could not open page",
            ),
          );
        return true;
      },
      openFile: (path, _title, location) => {
        void actions
          .resolveWorkspace(projectId, sessionId)
          .then((scope) =>
            scopedCommands(projectId, sessionId, platform).execute({
              id: "yomni.files.open",
              input: { ...location, path },
              locale: i18n.language,
              ...(scope.path ? { workspacePath: scope.path } : {}),
            }),
          )
          .catch(() => setLaunchError(fileOpenError));
        return true;
      },
    }),
    [
      workspace,
      pin, canPinSidebar, pinnedSidebarTitle, toggleSidebarPin,
      actions,
      platform,
      mainPanels,
      activeMainPanel,
      mainPanelTree,
      requestedMainPanel,
      canDetachPanel,
      detachPanel,
      returnMainPanel,
      stageTargets,
      setStageTarget,
      available,
      layout,
      canSplitRightRegion,
      toggleRight,
      rightNarrowExpanded,
      preferredLayout.visible.right,
      revealRight,
      revealTab,
      open,
      openLocal,
      renderLocal,
      closeKeys,
      descriptors,
      sessionId,
      projectId,
      fileOpenError,
      i18n.language,
    ],
  );
  // Catch unhandled application links, including anchors inside host panel ShadowRoots.
  // Native web pages and isolated plugin documents do not bubble into this document.
  const routeWebLink = useStableEvent((event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      (event.type === "auxclick" && event.button !== 1)
    )
      return;
    const anchor = event
      .composedPath()
      .find(
        (node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement,
      );
    const href = anchor?.getAttribute("href");
    if (!href || !/^(?:https?:|\/\/)/i.test(href)) return;
    // Explicit external links retain native navigation; Electron opens _blank
    // links with the system browser, independent of browser plugins.
    if (anchor?.dataset.openExternal === "true") return;
    event.preventDefault();
    value.openWeb(href, "");
  });
  useEffect(() => {
    window.addEventListener("click", routeWebLink);
    window.addEventListener("auxclick", routeWebLink);
    return () => {
      window.removeEventListener("click", routeWebLink);
      window.removeEventListener("auxclick", routeWebLink);
    };
  }, [routeWebLink]);
  return (
    <PanelScope value={value}>
      {launchError && <p role="alert">{launchError}</p>}
      {children}
    </PanelScope>
  );
}
