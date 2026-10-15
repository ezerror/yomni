import { createPortal } from "react-dom";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
} from "react";
import { useTranslation } from "react-i18next";
import { usePanels, type PanelTab } from "./PanelProvider";
import { PanelBoundary } from "./PanelBoundary";
import { usePluginView } from "../plugin-ui/usePluginView";
import { PluginView } from "../plugin-ui/PluginView";
import { HostPanelRenderer } from "../plugin-ui/HostPanelRenderer";
import { PluginFrontend } from "../plugin-ui/PluginFrontend";
import { OperationErrorCard } from "../errors/OperationErrorCard";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { ChildConversationPanel } from "../chat/ChildConversationPanel";
import { PlanSidePanel } from "../chat/PlanDocument";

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

function PluginPanelContent({ tab }: { tab: PanelTab }) {
  const { i18n } = useTranslation();
  const { projectId, sessionId: currentSessionId, descriptors } = usePluginUi();
  const currentDescriptor = descriptors.find((item) => item.id === tab.id);
  const remembered = useRef(currentDescriptor);
  if (currentDescriptor) remembered.current = currentDescriptor;
  const descriptor = currentDescriptor ?? remembered.current;
  const followsWorkspace = tab.scope === "project";
  // The host resolves the effective workspace (including task worktrees), and
  // reuses the page when ordinary conversations share the same directory.
  const sessionId = followsWorkspace ? currentSessionId : tab.sessionId;
  const { view, error, busy, act, retry } = usePluginView(
    tab.id,
    undefined,
    undefined,
    tab.resource,
    sessionId,
    followsWorkspace,
    !tab.frontend && !descriptor?.hostRenderer,
  );
  return (
    <>
      {error && (
        <OperationErrorCard
          cause={error}
          projectId={projectId}
          onRetry={retry}
        />
      )}
      {descriptor?.hostRenderer ? (
        <HostPanelRenderer
          owner={descriptor.owner}
          request={{
            id: tab.id,
            sessionId,
            ...(followsWorkspace ? { projectId } : {}),
            locale: i18n.language,
            ...(tab.resource ? { resource: tab.resource } : {}),
          }}
        />
      ) : tab.frontend ? (
        <PluginFrontend
          panel
          request={{
            id: tab.id,
            sessionId,
            ...(followsWorkspace ? { projectId } : {}),
            locale: i18n.language,
            ...(tab.resource ? { resource: tab.resource } : {}),
          }}
        />
      ) : view ? (
        <PluginView nodes={view.children} busy={busy} act={act} />
      ) : null}
    </>
  );
}

/** Kept outside the split tree so changing groups never remounts native plugin pages. */
export function PersistentTabContent({
  tab,
  layoutRevision,
}: {
  tab: PanelTab;
  layoutRevision: unknown;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "panel-mounted-content";
    return element;
  });
  useLayoutEffect(() => {
    const target = [
      ...document.querySelectorAll<HTMLElement>("[data-panel-target]"),
    ].find((element) => element.dataset.panelTarget === tab.key);
    if (target && host.parentElement !== target) {
      if (host.isConnected && "moveBefore" in target)
        (
          target as HTMLElement & {
            moveBefore(node: Node, child: Node | null): void;
          }
        ).moveBefore(host, null);
      else target.appendChild(host);
    }
  }, [host, tab.key, layoutRevision]);
  useEffect(() => () => host.remove(), [host]);
  return createPortal(
    <PanelBoundary
      fallback={
        zh
          ? "面板暂时不可用，对话不受影响。"
          : "Panel unavailable. Your conversation is unaffected."
      }
    >
      {tab.plan ? (
        <PlanSidePanel
          messageId={tab.plan.messageId}
          content={tab.plan.content}
        />
      ) : tab.childSessionId ? (
        <ChildConversationPanel sessionId={tab.childSessionId} />
      ) : tab.stageId ? (
        <StagePanelTarget id={tab.stageId} />
      ) : tab.id === "host.injected" ? (
        <div
          className="host-injection-panel"
          data-host-injection-panel={tab.resource}
        />
      ) : (
        <PluginPanelContent tab={tab} />
      )}
    </PanelBoundary>,
    host,
  );
}
