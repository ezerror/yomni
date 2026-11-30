import { uiDescriptorSlotId } from "@yomni/contracts";
import { scopedCommands } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type {
  PanelCheckpoint,
  PanelMetadata,
  PanelWorkspaceApi,
} from "@yomni/contracts";
import { useWorkspacePanels } from "./use-workspace-panels";
import { useTranslation } from "react-i18next";
import { useStableEvent } from "../../hooks/useStableEvent";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  type ContextType,
} from "react";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import {
  RIGHT_PANEL_COLLAPSE_WIDTH,
  SIDEBAR_COLLAPSE_WIDTH,
  useResponsivePanelVisibility,
} from "./useResponsivePanelVisibility";
import { keysToClose } from "./panel-tab-operations";
import { panelFileKey, panelFileTarget } from "./panel-file-target";
import { responsiveDockLayout } from "./dock-region-resize";
import {
  closeTabs,
  focusPane,
  initialDockLayout,
  moveTabToRegion,
  openTab,
  paneForTab,
  regionForPane,
  resizeSplit,
  reorderTab,
  selectTab,
  showRegion,
  splitTab,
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
  stageId?: string;
  key: string;
  id: string;
  resource?: string;
  title: string;
  sessionId: string;
  frontend: boolean;
}
const Context = createContext({
  stageTargets: new Map<string, HTMLElement>(),
  setStageTarget: (_id: string, _element: HTMLElement | null) => {},
  tabs: [] as PanelTab[],
  workspaceKey: "",
  retained: [] as { workspaceKey: string; tab: PanelTab }[],
  panelState: (_workspace: string, _key: string): PanelWorkspaceApi => ({
    updateMetadata() {},
    saveState() {},
  }),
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
  toggle: () => {},
  showLauncher: () => {},
  select: (_key: string) => {},
  close: (_key: string) => {},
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
});
export const usePanels = () => useContext(Context);
export function PanelProvider({
  children,
  ensureSession,
  shellWidth = Infinity,
  sidebarVisible = true,
  accountKey = "",
  adoptedDraftSessionId,
}: {
  ensureSession: () => Promise<void>;
  children: React.ReactNode;
  shellWidth?: number;
  sidebarVisible?: boolean;
  accountKey?: string;
  adoptedDraftSessionId?: string | undefined;
}): React.JSX.Element {
  const platform = useApplicationPlatform();
  const { descriptors, sessionId, projectId, actions } = usePluginUi();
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
        sessionId?: string;
        region?: DockRegion;
      }
    | undefined
  >(undefined);
  const [launchError, setLaunchError] = useState("");
  const workspace = useWorkspacePanels(
    projectId,
    sessionId,
    accountKey,
    adoptedDraftSessionId,
  );
  const { tabs, setTabs, layout: preferredLayout, setLayout } = workspace;
  const [canSplitRightRegion, setCanSplitRightRegion] = useState(true);
  const panelState = (scope: string, key: string): PanelWorkspaceApi => {
    const instance = workspace.instance(scope, key);
    return {
      get restored() {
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
  const { visible: rightVisible, reveal: revealRight } =
    useResponsivePanelVisibility(
      preferredLayout.visible.right,
      shellWidth <= SIDEBAR_COLLAPSE_WIDTH ||
        (sidebarVisible && shellWidth <= RIGHT_PANEL_COLLAPSE_WIDTH),
    );
  const layout = useMemo(
    () => responsiveDockLayout(preferredLayout, { canSplit: canSplitRightRegion, rightVisible }),
    [preferredLayout, canSplitRightRegion, rightVisible],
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
  }, [sessionId, actions]);
  useEffect(() => {
    const openHostPanel = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; title: string }>)
        .detail;
      if (!detail || !/^yomni\.[a-z0-9.-]+$/.test(detail.id)) return;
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
  }, [setTabs, setLayout]);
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
  const closeKeys = useStableEvent((keys: Set<string>) => {
    if (keys.size === 0) return;
    for (const tab of tabs) {
      if (keys.has(tab.key) && tab.nativeSurfaceId)
        void platform.surfaces.close(tab.nativeSurfaceId).catch(() => {});
    }
    setTabs((current) => current.filter((item) => !keys.has(item.key)));
    setLayout((current) => closeTabs(current, [...keys]));
  });
  const open = useStableEvent(
    (
      id: string,
      title: string,
      resource?: string,
      nativeSurfaceId?: string,
      region?: DockRegion,
      workspacePath?: string,
    ) => {
      const descriptor = descriptors.find(
        (item) =>
          item.id === id &&
          uiDescriptorSlotId(item) === "yomni.app-conversations.panels",
      );
      if (!descriptor) return;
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
      if (!sessionId && !descriptor.stageId && descriptor.scope !== "project") {
        if (pending.current) return;
        pending.current = {
          id,
          title,
          ...(resource ? { resource } : {}),
          ...(region ? { region } : {}),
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
        const openTarget = tab.id === id && tab.sessionId === sessionId
          ? panelFileTarget(tab.resource)
          : undefined;
        return (
          openTarget && panelFileKey(openTarget.path, workspacePath) === fileKey
        );
      });
      const key = match
        ? match.key
        : fileKey
          ? JSON.stringify([id, "file", sessionId, fileKey])
          : JSON.stringify([id, resource ?? ""]);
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
                    ...(nativeSurfaceId ? { nativeSurfaceId } : {}),
                  }
                : tab,
            )
          : [
              ...current,
              {
                key,
                id,
                title,
                sessionId,
                projectId,
                frontend: Boolean(descriptor.frontend),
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
      (!pending.current.sessionId || pending.current.sessionId === sessionId) &&
      descriptors.some((item) => item.id === pending.current!.id)
    ) {
      const next = pending.current;
      pending.current = undefined;
      open(next.id, next.title, next.resource, undefined, next.region);
    }
  }, [sessionId, descriptors]);
  useEffect(
    () =>
      platform.surfaces.onOpenPanel((value) => {
        if (value.projectId && value.projectId !== projectId) return;
        if (value.sessionId === sessionId)
          open(
            value.id,
            value.title,
            value.resource,
            value.nativeSurfaceId,
            undefined,
            value.workspacePath,
          );
      }),
    [sessionId, descriptors, projectId],
  );
  useEffect(() => {
    const handler = (event: Event) => {
      const target = (
        event as CustomEvent<{
          id: string;
          resource?: string;
          sessionId: string;
        }>
      ).detail;
      const descriptor = descriptors.find((item) => item.id === target.id);
      if (target.sessionId === sessionId && descriptor)
        open(
          target.id,
          descriptor.launcher?.title ?? target.id,
          target.resource,
        );
      else
        pending.current = {
          id: target.id,
          sessionId: target.sessionId,
          title: descriptor?.launcher?.title ?? target.id,
          ...(target.resource ? { resource: target.resource } : {}),
        };
    };
    window.addEventListener("yomni.notification-panel", handler);
    return () =>
      window.removeEventListener("yomni.notification-panel", handler);
  }, [sessionId, descriptors]);
  useEffect(
    () =>
      platform.surfaces.onClosePanel((value) => {
        if (value.sessionId !== sessionId) return;
        const key = JSON.stringify([value.id, value.resource ?? ""]);
        setLayout((current) => closeTabs(current, [key]));
        setTabs((current) =>
          current.filter(
            (tab) =>
              !(
                tab.sessionId === value.sessionId &&
                tab.key === JSON.stringify([value.id, value.resource ?? ""])
              ),
          ),
        );
      }),
    [sessionId, setTabs, setLayout],
  );
  const value = useMemo<ContextType<typeof Context>>(
    () => ({
      stageTargets,
      setStageTarget,
      tabs: available,
      workspaceKey: workspace.workspaceKey,
      retained: workspace.retained,
      panelState,
      geometry: (value) => setLayout((current) => ({ ...current, ...value })),
      layout,
      visible: layout.visible.right || layout.visible.bottom,
      canSplitRightRegion,
      setCanSplitRightRegion,
      rightAutoHidden: preferredLayout.visible.right && !layout.visible.right,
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
      stageTargets,
      setStageTarget,
      available,
      layout,
      canSplitRightRegion,
      toggleRight,
      preferredLayout.visible.right,
      revealRight,
      revealTab,
      open,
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
    <Context.Provider value={value}>
      {launchError && <p role="alert">{launchError}</p>}
      {children}
    </Context.Provider>
  );
}
