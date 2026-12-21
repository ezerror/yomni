import { SurfacePreparation } from "../../page-transition";
import { visibleDockTab } from "./prepared-panel-slots";
import { paneIds } from "./dock-layout";
import { createPortal } from "react-dom";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { useStableEvent } from "../../hooks/useStableEvent";
import { usePanels, type PanelTab } from "./PanelProvider";
import { PanelBoundary } from "./PanelBoundary";
import { usePluginView } from "../plugin-ui/usePluginView";
import { PluginView } from "../plugin-ui/PluginView";
import { HostPanelRenderer } from "../plugin-ui/HostPanelRenderer";
import { PluginFrontend } from "../plugin-ui/PluginFrontend";
import { OperationErrorCard } from "../errors/OperationErrorCard";
import { usePluginUi, useMountedSlotState, useMountedUiSlot } from "../plugin-ui/PluginUiProvider";
import { Button } from "@yomni/ui";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { preparePluginDependencies } from "@yomni/ui/plugin-module";
import { rendererSource } from "../plugin-ui/renderer-source";
import { movePanelHost } from "./panel-placement";

function StagePanelTarget({ id }: { id: string }) {
  const { setStageTarget } = usePanels();
  const target = useCallback(
    (element: HTMLDivElement | null) => setStageTarget(id, element),
    [id, setStageTarget],
  );
  return (
    <div ref={target} className="stage-panel-target" data-stage-panel={id} />
  );
}

type PluginPanelProps = {
  tab: PanelTab;
  active: boolean;
  workspaceKey: string;
  getPanels: () => ReturnType<typeof usePanels>;
};

const PluginPanelSlot = memo(function PluginPanelSlot({
  host, parking, preparing, ...props
}: PluginPanelProps & { host: HTMLElement; parking: RefObject<HTMLDivElement | null>; preparing: boolean }) {
  const mounted = useMountedSlotState("yomni.app-conversations.panels", {
    ...(props.tab.projectId !== undefined ? { projectId: props.tab.projectId } : {}),
    sessionId: props.tab.sessionId,
  }, preparing);
  const { tab } = props;
  // Project metadata can only suggest an inactive, restorable renderer.
  // hostPanelOpen rechecks owner, version, project and session before sending
  // any data. The actual slot replaces this hint as soon as it resolves.
  const hint = mounted.hints.find(item => item.id === tab.id &&
    item.prepareOnRestore && item.hostRenderer && !item.frontend && item.slot === "yomni.ui.panel");
  const descriptors = hint ? [hint] : mounted.descriptors;
  const descriptor = descriptors.find(item => item.id === tab.id);
  // A zero-sized parked viewport makes a virtualizer discard all its visible
  // rows. Keep the last real bounds for pure DOM panels. Native surfaces and
  // terminals still need their normal hide and suspend behavior.
  const retainSize = !!descriptor?.hostRenderer && !descriptor.nativeCapabilities?.length && !tab.frontend;
  useLayoutEffect(() => {
    if (!retainSize) {
      delete host.dataset.panelWidth;
      delete host.dataset.panelHeight;
      return;
    }
    if (!props.active) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || host.parentElement?.hasAttribute("data-panel-parking")) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        host.dataset.panelWidth = String(width);
        host.dataset.panelHeight = String(height);
      }
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [host, props.active, retainSize]);
  const [preparedTab, setPreparedTab] = useState<PanelTab>();
  const prepared = preparedTab === tab;
  const eligible = preparing && !!descriptor?.prepareOnRestore &&
    !!descriptor.restoreVersion && retainSize && !descriptor.sandboxDocuments &&
    descriptor.scope !== "project" && !tab.checkpoint?.reconnect &&
    (!tab.checkpoint || tab.checkpoint.version === descriptor.restoreVersion);
  const { getPanels, workspaceKey } = props;
  useLayoutEffect(() => {
    if (!eligible) return;
    const slots = getPanels().preparedSlots;
    let idle: number | undefined;
    let timer: number | undefined;
    const cancel = () => {
      clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
    const start = () => {
      cancel();
      setPreparedTab(tab);
    };
    const release = slots.claim(workspaceKey, tab, start);
    if (!release) return;
    // A click already selected this pending transcript. Start the saved
    // panel while the editor binds instead of waiting for the idle timer.
    if (slots.isOpening(tab)) {
      setPreparedTab(tab);
      return release;
    }
    timer = window.setTimeout(() => {
      idle = window.requestIdleCallback(start);
    }, 180);
    return () => {
      cancel();
      release();
    };
  }, [eligible, getPanels, workspaceKey, tab]);
  useLayoutEffect(() => {
    if (!eligible || !prepared || !parking.current) return;
    const { dockWidth, dockHeight } = parking.current.dataset;
    // Give virtualized rows real bounds while inert. ResizeObserver takes
    // over with the exact split dimensions once the slot is promoted.
    host.dataset.panelWidth = String(Math.round((Number(dockWidth) || innerWidth) * 0.4));
    host.dataset.panelHeight = String(Number(dockHeight) || innerHeight);
    movePanelHost(host, parking.current);
  }, [eligible, prepared, parking, host]);
  if ((!preparing && preparedTab) || (prepared && eligible)) {
    const finish = () => getPanels().preparedSlots.finish(tab);
    // Keep the boundary in place across promotion so React preserves the
    // admitted panel, worker pool and scroll position.
    return (
      <SurfacePreparation onReady={finish} onError={finish} visible={props.active}>
        <PluginPanelContent {...props} preparing={preparing} descriptors={descriptors} />
      </SurfacePreparation>
    );
  }
  if (!preparing)
    return <PluginPanelContent {...props} preparing={preparing} descriptors={descriptors} />;
  // All other panels can prepare static dependencies only.
  if (!descriptor?.hostRenderer || !descriptor.restoreVersion || tab.frontend ||
      descriptor.nativeCapabilities?.length || tab.checkpoint?.reconnect ||
      (tab.checkpoint && tab.checkpoint.version !== descriptor.restoreVersion)) return null;
  return <PreparePanelSource tab={tab} owner={descriptor.owner} />;
});

function PreparePanelSource({ tab, owner }: { tab: PanelTab; owner: string }) {
  const platform = useApplicationPlatform();
  const { projectId, resolveProjectId, codeRevisions, accountKey } = usePluginUi({ select: "project" });
  const project = resolveProjectId(tab.projectId ?? projectId);
  useEffect(() => {
    if (!project) return;
    void rendererSource(platform, tab.id, project, codeRevisions[owner] ?? 0, {
      revisions: codeRevisions, account: accountKey, owner,
    }).then(preparePluginDependencies).catch(() => {});
  }, [platform, project, tab.id, owner, accountKey, codeRevisions]);
  return null;
}

function PluginPanelContent({
  descriptors,
  preparing,
  getPanels,
  tab,
  active,
  workspaceKey,
}: PluginPanelProps & { preparing: boolean; descriptors: ReturnType<typeof useMountedUiSlot> }) {
  const [workspace] = useState(() => getPanels().panelState(workspaceKey, tab.key, preparing ? tab : undefined));
  // Keep the initial request stable when a live panel changes its retention.
  const reconnect = useRef(tab.restored && tab.checkpoint?.reconnect === true && tab.checkpoint.version === 1).current;
  const [resumed, setResumed] = useState(!tab.restored);
  const { i18n } = useTranslation();
  const { projectId, resolveProjectId, codeRevisions } = usePluginUi({ select: "project" });
  const currentDescriptor = descriptors.find((item) => item.id === tab.id);
  const remembered = useRef(currentDescriptor);
  if (currentDescriptor) remembered.current = currentDescriptor;
  const descriptor = currentDescriptor ?? remembered.current;
  const followsWorkspace = tab.scope === "project";
  // A conversation panel keeps its own session; only a project panel may be
  // mounted as a project-scoped surface. Sending projectId for both made the
  // host reject conversation panels opened from a conversation tab.
  const projectScoped = followsWorkspace || descriptor?.scope === "project";
  // Each restored panel keeps its opening conversation and effective workspace.
  const sessionId = tab.sessionId;
  const ownerProject = resolveProjectId(tab.projectId ?? projectId);
  const restorable =
    !!descriptor?.restoreVersion &&
    (!tab.checkpoint || tab.checkpoint.version === descriptor.restoreVersion);
  const reconnectOnly = reconnect && !!descriptor?.hostRenderer && descriptor.nativeCapabilities?.includes("terminal");
  const permitted = resumed || reconnectOnly || restorable || tab.restored !== true;
  if (!descriptor)
    return (
      <p role="status">
        {i18n.language.startsWith("zh")
          ? "面板不可用，请检查插件设置。"
          : "Panel unavailable. Check plugin settings."}
      </p>
    );
  if (!permitted)
    return (
      <Button type="button" onClick={() => setResumed(true)}>
        {i18n.language.startsWith("zh") ? "重新打开面板" : "Reopen panel"}
      </Button>
    );
  return (
    <>
      {descriptor?.hostRenderer ? (
        <HostPanelRenderer
          owner={descriptor.owner}
          messageRenderer={descriptor.messageRenderer}
          active={active}
          {...(preparing && descriptor.restoreVersion
            ? { preparation: { projectId: ownerProject ?? "", owner: descriptor.owner, version: descriptor.restoreVersion } }
            : {})}
          workspace={workspace}
          onBound={reconnectOnly && tab.instance ? () => getPanels().panelBound(tab.instance!) : undefined}
          onOpenFailure={
            tab.onOpenFailure && ((cause) => {
              if (tab.instance) getPanels().closeMainPanel(tab.instance);
              tab.onOpenFailure?.(cause);
            })
          }
          request={{
            id: tab.id,
            sessionId,
            ...(reconnectOnly ? { reconnectOnly: true } : {}),
            ...(projectScoped && ownerProject
              ? { projectId: ownerProject }
              : {}),
            locale: i18n.language,
            ...(tab.resource ? { resource: tab.resource } : {}),
          }}
        />
      ) : tab.frontend ? (
        <PluginFrontend
          key={`${descriptor.owner}:${codeRevisions[descriptor.owner] ?? 0}`}
          panel
          request={{
            id: tab.id,
            sessionId,
            ...(projectScoped && ownerProject
              ? { projectId: ownerProject }
              : {}),
            locale: i18n.language,
            ...(tab.resource ? { resource: tab.resource } : {}),
          }}
        />
      ) : (
        <PanelView tab={tab} active={active} />
      )}
    </>
  );
}

// Only declarative views depend on live view revisions. Host renderers
// and native frontends update through their own bindings.
function PanelView({ tab, active }: Pick<PluginPanelProps, "tab" | "active">) {
  const { projectId } = usePluginUi({ select: "project" });
  const { view, error, busy, act, retry } = usePluginView(
    tab.id,
    undefined,
    undefined,
    tab.resource,
    tab.sessionId,
    tab.scope === "project",
    active,
    tab.projectId,
  );
  return (
    <>
      {error && <OperationErrorCard cause={error} projectId={projectId} onRetry={retry} />}
      {view && <PluginView nodes={view.children} busy={busy} act={act} />}
    </>
  );
}

/** Kept outside the split tree so changing groups never remounts native plugin pages. */
export function PersistentTabContent({
  tab,
  layoutRevision,
  workspaceKey,
  parking,
  preparing,
}: {
  preparing: boolean;
  tab: PanelTab;
  layoutRevision: unknown;
  workspaceKey: string;
  parking: RefObject<HTMLDivElement | null>;
}) {
  const { i18n } = useTranslation();
  const { actions } = usePluginUi({ select: "project" });
  const zh = i18n.language.startsWith("zh");
  const panels = usePanels();
  // Keep lifecycle commands current without subscribing parked renderers
  // to every dock layout. Panel state is captured at the first real mount.
  const getPanels = useStableEvent(() => panels);
  const instance = tab.instance ?? tab.key;
  const inMain = panels.mainPanelTree
    ? paneIds(panels.mainPanelTree).includes(instance)
    : panels.activeMainPanel === instance;
  const visible = !preparing && (inMain ||
    (panels.workspaceKey === workspaceKey && visibleDockTab(panels.layout, tab.key)));
  // Claim parked retained panels too, so closing an unselected tab releases its process.
  const [loaded, setLoaded] = useState(visible || !!(tab.restored && tab.checkpoint?.reconnect));
  useEffect(() => {
    if (visible) setLoaded(true);
  }, [visible]);
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "panel-mounted-content";
    element.dataset.panelHost = instance;
    return element;
  });
  useLayoutEffect(() => {
    if (preparing) return;
    const targetName = inMain ? "data-main-panel-target" : "data-panel-target";
    // Leave inactive tabs parked across workspace changes. Their portals and
    // plugin lifetimes survive, without moving every hidden subtree twice.
    const target = visible
      ? document.querySelector<HTMLElement>(`[${targetName}="${CSS.escape(instance)}"]`)
      : null;
    if (!visible && host.isConnected && host.dataset.panelWidth &&
      host.parentElement?.dataset.panelStandby === instance) return;
    const destination = target ?? parking.current;
    if (destination) movePanelHost(host, destination);
  }, [host, instance, inMain, visible, layoutRevision, panels.mainPanelTree, panels.workspaceKey, parking, preparing]);
  useEffect(() => () => host.remove(), [host]);
  if (!loaded && !visible && !preparing) return null;
  return createPortal(
    <PanelBoundary
      fallback={
        zh
          ? "面板暂时不可用，对话不受影响。"
          : "Panel unavailable. Your conversation is unaffected."
      }
    >
      {tab.local ? panels.renderLocal(tab, visible) : tab.childSessionId ? (
        <Suspense fallback={null}>
          {actions.renderChildConversation?.(tab.childSessionId)}
        </Suspense>
      ) : tab.stageId ? (
        <StagePanelTarget id={tab.stageId} />
      ) : tab.id === "host.injected" ? (
        <div
          className="host-injection-panel"
          data-host-injection-panel={tab.resource}
        />
      ) : (
        <PluginPanelSlot
          getPanels={getPanels}
          host={host}
          preparing={preparing}
          parking={parking}
          tab={tab}
          active={visible}
          workspaceKey={workspaceKey}
        />
      )}
    </PanelBoundary>,
    host,
  );
}
