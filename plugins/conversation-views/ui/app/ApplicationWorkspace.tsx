import { useInputPreferences } from "@yomni/ui-runtime/preference-storage";
import { Tooltip } from "@yomni/ui/tooltip";
import { PanelLeft } from "@yomni/ui/icons";
import { ProjectRail, ResumeList, ProjectMark, workspaceAge } from "@yomni/ui";
import { ConversationActivityProvider } from "../features/conversations/useConversationActivity";
import type { ComposerPreparation } from "../features/chat/ChatComposer";
import { NativeConversationList } from "../features/conversations/NativeConversationList";
import { conversationModel, conversationModelLocked, saveConversationModel } from "../features/chat/conversation-model";
import { useProjectScopeRestore } from "./use-project-scope-restore";
import { useApplicationContributions } from "@yomni/ui-runtime";
import {
  composerDraftKey,
  useComposerDrafts,
  type ComposerDraft,
  type ComposerDraftController,
} from "@yomni/plugin-sdk/composer-ui";
import { createStatusSelections } from "../features/chat/status-selections";
import { createConversationTabStore } from "../features/chat/conversation-tab-store";
import {
  ConversationTabs,
  type ConversationTab,
} from "../features/chat/ConversationTabs";
import type { NotificationNavigation } from "@yomni/contracts/notifications-entry";
import { Blocks, Gauge, Plug } from "@yomni/ui/icons";
import type {
  ApplicationLayoutRegions,
  ApplicationLaunchInput,
  StatusBarConversationScope,
  WorkspaceModes,
} from "@yomni/contracts/application-ui";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import { parseConversationLink } from "@yomni/contracts/application-ui";
import { claimConversationLinkLaunch, openConversationLinkEvent } from "./conversation-link-event";
import { PluginComposerEdgeSlot, PluginWorkbench } from "@yomni/ui-runtime";
import { useMountedUiSlot, useUiSlotDirectory } from "@yomni/ui-runtime";
import type { PluginUiActions } from "@yomni/ui-runtime";
import { runApi } from "./run-api";
import { ChildConversationPanel } from "../features/chat/ChildConversationPanel";
import { SideConversationPanel, useSideConversationClose } from "../features/chat/SideConversationPanel";
import { sideConversationPanelId } from "../features/chat/SideConversationActions";
import { ApplicationContribution } from "@yomni/ui-runtime";
import {
  ApplicationPlatformProvider,
  useApplicationPlatform,
} from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { conversationWorkspace } from "./conversation-workspace";
import { scopedCommands } from "@yomni/plugin-sdk/application-clients";
import { AGENT_SESSION_HISTORY_OPEN_TOPIC } from "@yomni/contracts/model-cli";
import { domainProjectId, domainUiRequest } from "./project-scope";
import { WORKBENCH_OPEN_CONVERSATION } from "./workbench-tray";
import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
import { observePluginChanges } from "@yomni/plugin-sdk/application-clients";
import {
  useConversationReadTracking,
  useConversationUnread,
} from "../features/conversations/conversation-read-state";
import { Button } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import {
  ConversationNavigation,
  ConversationRoutingError,
  resolveConversationRoute,
  resolveConversationMessageId,
  isConversationNavigationPending,
  waitForConversationNavigation,
  type ConversationRoute,
} from "./conversation-routing";
import { ConversationSourceSurface } from "./ConversationSourceSurface";
import type {
  AutomationOverviewEntry,
  NativeConversationPresentation,
  WorkspaceModeContext,
  PluginWorkspaceModeProps,
} from "@yomni/contracts";
import { isWorkspaceSection, WorkspaceModePicker, WorkspaceModeRenderer, type WorkspaceSidebarSection } from "@yomni/ui-runtime";
import { reportOperationError } from "../features/errors/operation-error-events";
import { ActivityBar, SidebarFooter } from "@yomni/ui-runtime";
import {
  useNavigationLayout,
  workbenchIcon,
  workbenchTitle,
} from "@yomni/ui-runtime";
import {
  SidebarNavigation,
  type SidebarNavigationNode,
  type SidebarNavigationGroup,
} from "@yomni/ui";
import type { PluginUiDescriptor } from "@yomni/contracts";
import {
  useRunStreamStore,
  useRunningSessions,
  useSessionRunStream,
  type RunStreamStore,
} from "../features/chat/useRunStreams";
import { useGlobalModel } from "./useGlobalModel";
import { AgentInstallView } from "../features/chat/AgentInstallView";
import { lazy, Suspense, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { PanelProvider, usePanels } from "@yomni/ui-runtime";
import { useStableEvent } from "../features/chat/useStableEvent";
import { useResponsivePanelVisibility } from "@yomni/ui-runtime";
import { PanelDock } from "@yomni/ui-runtime";
import {
  LEFT_SIDEBAR_MIN_WIDTH,
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  LEFT_SIDEBAR_COLLAPSE_WIDTH,
  leftSidebarWidth,
  leftSidebarDragWidth,
} from "@yomni/ui-runtime";
import { PluginUiProvider } from "@yomni/ui-runtime";
import { scopedUiSession } from "@yomni/ui-runtime";
import {
  OperationErrorCard,
  OperationErrorOverlay,
} from "../features/errors/OperationErrorCard";
import { Sidebar, type SidebarProjectPresentation } from "./Sidebar";
import { ConversationList } from "../features/conversations/ConversationList";
import { useSidebarWorktrees } from "../features/conversations/useSidebarWorktrees";
import { useSidebarConversationStyle } from "./sidebar-preferences";
import { CommandPalette } from "./CommandPalette";
import { ChatWorkspace, ConversationSlots, type FirstSendHandoff } from "../features/chat/ChatWorkspace";
import { HostInjections } from "./HostInjections";
import { useConversations } from "../features/chat/useConversations";
import { ConversationRegion, type ConversationView } from "../features/chat/conversation-view";
import { ConversationPanes } from "../features/chat/ConversationPanes";
import { conversationApi } from "./conversation-api";
import { useModelProfiles } from "./useModelProfiles";
import { readSettingsPresentation } from "./settings-presentation";
import {
  AUTOMATION_OVERVIEW_PAGE,
  WorkbenchPages,
  workbenchPageTarget,
} from "./workbench-pages";
import { AutomationOverview } from "./AutomationOverview";
import { automationOverviewScope } from "./automation-overview-data";

type SettingsSection = string;
const nativeWorkbenchPages: readonly string[] = [
  "plugins",
  "connectors",
  AUTOMATION_OVERVIEW_PAGE,
];
function WorkbenchOutlet({ id, projectId, resource }: {
  id: string;
  projectId: string;
  resource?: string | undefined;
}) {
  const items = useMountedUiSlot("yomni.app-conversations.workbenches", {
    projectId,
    sessionId: "",
  });
  const descriptor = items.find((item) => item.id === id);
  return descriptor ? <PluginWorkbench descriptor={descriptor} projectId={projectId} resource={resource} /> : null;
}
const region =
  (name: string, scope: "conversation" | "application" = "conversation") =>
  (props: Record<string, any>) => (
    <ApplicationContribution
      slot={`yomni.app-conversations.${name}`}
      context={
        scope === "application"
          ? {}
          : {
              ...(domainProjectId(props.projectId)
                ? { projectId: domainProjectId(props.projectId) }
                : {}),
              ...(props.sessionId ? { sessionId: props.sessionId } : {}),
            }
      }
      ownerProps={props}
    />
  );

const ConnectorWorkbench = region("connectors");
const PluginSettingsPage = region("plugins");
const SettingsPage = region("settings");
// Persistent chrome receives the current location through props without
// replacing its application-scoped contribution mount on each navigation.
const NotificationEntry = region("notification-entry", "application");
export interface ApplicationWorkspaceProps {
  readonly api: { readonly command: { execute(id: string, input: unknown): Promise<unknown> } };
  readonly accountKey?: string;
  readonly notificationClientId: string;
  readonly modes: WorkspaceModes;
  readonly renderLayout: (
    props: ApplicationLayoutRegions<React.ReactNode>,
  ) => React.ReactNode;
}
function ProjectFallback({
  onSnapshot,
}: {
  onSnapshot: (value: ProjectUiState) => void;
}) {
  useEffect(() => {
    onSnapshot({
      snapshot: { activeId: "independent", items: [] },
      busy: false,
      error: "",
    });
  }, [onSnapshot]);
  return null;
}
function ProjectProjection({
  locale,
  onSnapshot,
}: {
  locale: string;
  onSnapshot: (value: {
    snapshot: import("@yomni/contracts").ProjectSnapshot | null;
    busy: boolean;
    error: string;
  }) => void;
}) {
  const state = useApplicationContributions({
    slot: "yomni.app-conversations.project-state",
    context: { locale },
  });
  if (!state.ready) return null;
  if (state.items.length)
    return (
      <>
        {state.render(state.items, {
          onSnapshot,
          onError: reportOperationError,
        })}
      </>
    );
  return <ProjectFallback onSnapshot={onSnapshot} />;
}
interface ProjectUiState {
  snapshot: import("@yomni/contracts").ProjectSnapshot;
  error: string;
  busy: boolean;
}

function StreamingChatWorkspace({
  streamStore,
  ...props
}: Omit<React.ComponentProps<typeof ChatWorkspace>, "streams"> & {
  streamStore: RunStreamStore;
}): React.JSX.Element {
  const sessionId = props.conversation?.id ?? "";
  const stream = useSessionRunStream(streamStore, sessionId);
  const streams = useMemo(
    () => (sessionId ? { [sessionId]: stream } : {}),
    [sessionId, stream],
  );
  return <ChatWorkspace {...props} streams={streams} />;
}

interface ApplicationNavigation {
  readonly projectId?: string | undefined;
  readonly target: import("@yomni/contracts").NotificationTarget;
  readonly key: number;
  readonly attention?: boolean | undefined;
  readonly messageId?: string | undefined;
  readonly messageMatchText?: string | undefined;
  readonly route?: ConversationRoute | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly resolving?: boolean | undefined;
  readonly stageConversation?: boolean;
  readonly deferPanel?: boolean | undefined;
  readonly takeConversation?: () =>
    Awaited<ReturnType<typeof conversationApi.get>> | undefined;
}

type ConversationPanelTarget = Extract<import("@yomni/contracts").NotificationTarget, { type: "panel" }>;
interface ConversationPanelBatch {
  sessionId: string;
  projectId?: string | undefined;
  targets: ConversationPanelTarget[];
  signal?: AbortSignal | undefined;
}

function ConversationReadTracking({
  sessionId,
}: {
  sessionId: string | undefined;
}) {
  const { activeMainPanel } = usePanels();
  useConversationReadTracking(activeMainPanel ? undefined : sessionId);
  return null;
}

export function ApplicationWorkspace({
  api: { command },
  renderLayout,
  modes,
  accountKey = "",
  notificationClientId,
}: ApplicationWorkspaceProps): React.JSX.Element {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const [projectsReady, setProjectsReady] = useState(false);
  const independentProjectId = useRef("independent");
  const [projectState, setProjectState] = useState<ProjectUiState>({
    snapshot: { activeId: "independent", items: [] },
    busy: false,
    error: "",
  });
  const receiveProjects = useStableEvent(
    (value: {
      snapshot: import("@yomni/contracts").ProjectSnapshot | null;
      busy: boolean;
      error: string;
    }) => {
      // Keep the original local draft namespace when a profile starts without a project.
      if (!projectsReady && value.snapshot?.activeId === "")
        independentProjectId.current = "";
      setProjectsReady(value.snapshot !== null);
      if (value.snapshot)
        setProjectState({ ...value, snapshot: value.snapshot });
    },
  );
  const [independentWorkspace, setIndependentWorkspace] = useState(false);
  const [modeProject, setModeProject] = useState<string>();
  const modeProjectRequest = useRef<number | undefined>(undefined);
  const projects = {
    ...projectState,
    async perform(action: () => Promise<void>) {
      setProjectState((value) => ({ ...value, busy: true }));
      try {
        await action();
      } catch (cause) {
        reportOperationError(cause);
      } finally {
        setProjectState((value) => ({ ...value, busy: false }));
      }
    },
    snapshot: projectState.snapshot && {
      ...projectState.snapshot,
      activeId:
        modeProject ??
        (independentWorkspace
          ? independentProjectId.current
          : projectState.snapshot.activeId),
    },
  };
  const account = accountKey;
  const { i18n, t } = useTranslation("core");
  const routing = useRef(new ConversationNavigation());
  const navigationReads = useRef(new Set<string>());
  const openingConversation = useRef<AbortSignal | undefined>(undefined);
  useEffect(
    () => services.conversations.onChanged(({ sessionId }) => {
      navigationReads.current.delete(sessionId);
    }),
    [services],
  );
  const completion = useRef<
    { id: number; complete(value: boolean): void } | undefined
  >(undefined);
  const [routingBusy, setRoutingBusy] = useState(false);
  useEffect(() => () => routing.current.cancel(), []);
  const [routingFailure, setRoutingFailure] = useState<{
    sessionId: string;
    code: ConversationRoutingError["code"];
    target?: import("@yomni/contracts").NotificationTarget | undefined;
    attention?: boolean | undefined;
    messageId?: string | undefined;
    messageMatchText?: string | undefined;
    expectedProjectId?: string | undefined;
    childPanel?: boolean | undefined;
    link?: boolean | undefined;
  }>();
  const modeLocationsKey = `yomni.workspace-mode.locations.v1:${account}`;
  const modeLocations = useRef(
    new Map<string, { projectId: string; scope: string }>(
      (() => {
        try {
          const saved: unknown = JSON.parse(
            localStorage.getItem(modeLocationsKey) ?? "[]",
          );
          return Array.isArray(saved)
            ? saved.filter(
                (entry) =>
                  Array.isArray(entry) &&
                  typeof entry[0] === "string" &&
                  typeof entry[1]?.projectId === "string" &&
                  typeof entry[1]?.scope === "string",
              )
            : [];
        } catch {
          return [];
        }
      })(),
    ),
  );
  const navigationKey = `yomni:workspace-scope:${account}`;
  const [scope, setScope] = useState(() => {
    try {
      return localStorage.getItem(navigationKey) || "recent";
    } catch {
      return "recent";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(navigationKey, scope);
    } catch {}
  }, [scope, navigationKey]);
  const changeScope = async (value: string): Promise<boolean> => {
    routing.current.cancel();
    setRoutingBusy(false);
    setRoutingFailure(undefined);
    if (!domainProjectId(value)) {
      setIndependentWorkspace(true);
      setScope(value);
      return true;
    }
    let selected = false;
    await projects.perform(async () => {
      await services.projects.select(value);
      setIndependentWorkspace(false);
      setScope(value);
      selected = true;
    });
    return selected;
  };
  useProjectScopeRestore({
    ready: projectsReady,
    snapshot: projects.snapshot,
    scope,
    busy: projects.busy || routingBusy,
    changeScope,
  });
  const [navigation, setNavigation] = useState<ApplicationNavigation>();
  const openingPanels = useRef<ConversationPanelBatch | undefined>(undefined);
  const rememberModeLocation = useStableEvent(() => {
    if (modes.active && projects.snapshot)
      modeLocations.current.set(modes.active.item.id, {
        projectId: projects.snapshot.activeId,
        scope,
      });
    try {
      localStorage.setItem(
        modeLocationsKey,
        JSON.stringify([...modeLocations.current]),
      );
    } catch {}
  });
  const openConversation = useStableEvent(
    async (
      sessionId: string,
      options: {
        target?: import("@yomni/contracts").NotificationTarget | undefined;
        attention?: boolean | undefined;
        messageId?: string | undefined;
        messageMatchText?: string | undefined;
        expectedProjectId?: string | undefined;
        childPanel?: boolean | undefined;
        link?: boolean | undefined;
        panels?: ConversationPanelBatch | undefined;
      } = {},
    ): Promise<boolean> => {
      const request = routing.current.begin();
      openingConversation.current = request.signal;
      if (options.panels) options.panels.signal = request.signal;
      const reads = new Set<string>([sessionId]);
      navigationReads.current = reads;
      let availableSnapshot: Awaited<ReturnType<typeof conversationApi.get>> | undefined;
      // A workspace section supplies its own conversation and has no outgoing
      // native pane to hold. Let it restore its saved session as before.
      const stageConversation = (!modes.active || modes.active.item.content.conversationSource === "project") &&
        !options.target && !options.attention && !options.link &&
        !options.panels && !options.childPanel && !options.messageId;
      setRoutingBusy(true);
      setRoutingFailure(undefined);
      setNavigation({
        projectId: projects.snapshot?.activeId ?? "independent",
        target: options.target ?? { type: "conversation", sessionId },
        key: request.id,
        signal: request.signal,
        resolving: true,
        stageConversation,
      });
      try {
        let conversation = await conversationApi.get(
          sessionId as import("@yomni/contracts").SessionId,
          request.signal,
        );
        request.signal.throwIfAborted();
        if (!conversation || conversation.deletedAt)
          throw new ConversationRoutingError("unavailable");
        if (
          options.link &&
          (conversation.recordRevision === undefined ||
            conversation.sideConversation?.persistence === "temporary" ||
            (conversation.projectId &&
              !projects.snapshot.items.some(({ id }) => id === conversation!.projectId)))
        )
          throw new ConversationRoutingError("unavailable");
        if (
          options.expectedProjectId !== undefined &&
          conversation.projectId !== domainProjectId(options.expectedProjectId)
        )
          throw new ConversationRoutingError("unavailable");
        if (options.link && conversation.archived)
          throw new ConversationRoutingError("archived");
        let childSessionId: string | undefined;
        if (options.childPanel && conversation.delegationSource) {
          reads.add(conversation.delegationSource.parentSessionId);
          const parent = await conversationApi.get(
            conversation.delegationSource.parentSessionId,
            request.signal,
          );
          request.signal.throwIfAborted();
          if (
            parent &&
            !parent.deletedAt &&
            parent.projectId === conversation.projectId
          ) {
            childSessionId = conversation.id;
            conversation = parent;
          }
        }
        const messageId =
          options.messageId === undefined || childSessionId
            ? undefined
            : resolveConversationMessageId(conversation.messages, options.messageId, options.link === true);
        if (
          options.messageId &&
          !childSessionId &&
          messageId === undefined
        )
          throw new ConversationRoutingError(options.link ? "message-unavailable" : "unavailable");
        const descriptors =
          conversation.scheduledSource &&
          conversation.scheduledSource.conversationMode !== "native"
            ? await scopedPlugins(conversation.projectId, conversation.id).ui()
            : [];
        request.signal.throwIfAborted();
        const route = await resolveConversationRoute(
          conversation,
          modes.entries,
          descriptors,
          request.signal,
        );
        if (route.modeId !== modes.active?.item.id) rememberModeLocation();
        const resolvedConversation = conversation;
        await routing.current.selectProject(request.signal, async () => {
          request.signal.throwIfAborted();
          if (resolvedConversation.projectId) {
            // The route already owns the busy state. Publishing two project
            // busy updates would rebuild the current surface before selection.
            try {
              await services.projects.select(resolvedConversation.projectId);
            } catch (cause) {
              reportOperationError(cause);
              throw new ConversationRoutingError("unavailable");
            }
          }
          setIndependentWorkspace(!resolvedConversation.projectId);
        });
        request.signal.throwIfAborted();
        modes.select(route.modeId);
        if (scope !== "recent")
          setScope(conversation.projectId ?? "independent");
        const applied = new Promise<boolean>((resolve) => {
          const abort = () => resolve(false);
          request.signal.addEventListener("abort", abort, { once: true });
          completion.current = {
            id: request.id,
            complete: (value) => {
              request.signal.removeEventListener("abort", abort);
              resolve(value);
            },
          };
        });
        availableSnapshot = conversation;
        setNavigation({
          projectId: conversation.projectId,
          target: options.target ?? {
            type: "conversation",
            sessionId: conversation.id,
          },
          attention: options.attention,
          messageId,
          messageMatchText: childSessionId ? undefined : options.messageMatchText,
          key: request.id,
          route,
          stageConversation: stageConversation && !route.surface && route.contextKey === undefined,
          deferPanel: !!options.panels,
          signal: request.signal,
          takeConversation: () => {
            const value = availableSnapshot;
            availableSnapshot = undefined;
            return value && reads.has(value.id) ? value : undefined;
          },
        });
        if (!(await waitForConversationNavigation(applied, request.signal))) {
          request.signal.throwIfAborted();
          throw new ConversationRoutingError("unavailable");
        }
        request.signal.throwIfAborted();
        for (const panel of options.panels?.targets ?? [])
          window.dispatchEvent(
            new CustomEvent("yomni.notification-panel", {
              detail: { ...panel, signal: request.signal },
            }),
          );
        if (childSessionId)
          window.dispatchEvent(
            new CustomEvent("yomni.open-child", {
              detail: { sessionId: childSessionId },
            }),
          );
        return true;
      } catch (error) {
        if (!request.signal.aborted) {
          console.warn("Conversation source navigation failed", error);
          routing.current.cancel();
          setRoutingBusy(false);
          setRoutingFailure({
            sessionId,
            ...options,
            code:
              error instanceof ConversationRoutingError
                ? error.code
                : "unavailable",
          });
        }
        return false;
      } finally {
        availableSnapshot = undefined;
        if (openingConversation.current === request.signal) openingConversation.current = undefined;
        if (navigationReads.current === reads) reads.clear();
        if (!request.signal.aborted) setRoutingBusy(false);
      }
    },
  );
  const changeMode = useStableEvent(async (id: string) => {
    const request = routing.current.begin();
    modeProjectRequest.current = request.id;
    setRoutingBusy(false);
    setRoutingFailure(undefined);
    rememberModeLocation();
    const previous = modeLocations.current.get(id);
    setModeProject(projects.snapshot.activeId);
    try {
      if (previous && domainProjectId(previous.projectId)) {
        let selected = false;
        await routing.current.selectProject(request.signal, () =>
          projects.perform(async () => {
            request.signal.throwIfAborted();
            await services.projects.select(previous.projectId);
            selected = true;
          }),
        );
        if (!selected) return;
      }
      request.signal.throwIfAborted();
      if (previous) {
        setIndependentWorkspace(!domainProjectId(previous.projectId));
        setScope(previous.scope);
      }
      modes.select(id);
      setNavigation(undefined);
    } catch (error) {
      if (!request.signal.aborted) reportOperationError(error);
    } finally {
      if (modeProjectRequest.current === request.id) setModeProject(undefined);
    }
  });
  useEffect(
    () =>
      platform.surfaces.onOpenConversation((value) => {
        const { projectId, sessionId, panel } = value;
        if (panel && !value.messageId) {
          const target = { type: "panel" as const, sessionId, ...panel };
          const current = openingPanels.current;
          if (current?.sessionId === sessionId && current.projectId === projectId &&
            !current.signal?.aborted) {
            current.targets.push(target);
            return;
          }
          const batch = { sessionId, projectId, targets: [target] };
          openingPanels.current = batch;
          void openConversation(sessionId, { expectedProjectId: projectId, target, panels: batch }).finally(() => {
            if (openingPanels.current === batch) openingPanels.current = undefined;
          });
          return;
        }
        void openConversation(value.sessionId, {
          messageId: value.messageId,
          expectedProjectId: value.projectId,
          ...(value.panel ? { target: { type: "panel", sessionId: value.sessionId, ...value.panel } } : {}),
        });
      }),
    [projects.snapshot?.activeId, scope],
  );
  useEffect(() => platform.window.onDelivery((delivery) => {
    if (delivery.source !== "yomni.model-cli" || delivery.topic !== AGENT_SESSION_HISTORY_OPEN_TOPIC) return;
    const target = delivery.payload as { sessionId?: unknown; projectId?: unknown } | null;
    const { sessionId, projectId } = target ?? {};
    if (typeof sessionId !== "string" || typeof projectId !== "string" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId) ||
      !projects.snapshot.items.some((item) => item.id === projectId)) {
      void platform.window.respondDelivery(delivery.id, false).catch(() => {});
      return;
    }
    void platform.window.respondDelivery(delivery.id, true)
      .then(() => openConversation(sessionId, { expectedProjectId: projectId }))
      .catch(reportOperationError);
  }), [platform.window, projects.snapshot.items, openConversation]);
  useEffect(() => {
    const open = (event: Event) => {
      const { sessionId } = (event as CustomEvent<{ sessionId: string }>)
        .detail;
      void openConversation(sessionId);
    };
    window.addEventListener(WORKBENCH_OPEN_CONVERSATION, open);
    return () => window.removeEventListener(WORKBENCH_OPEN_CONVERSATION, open);
  }, [openConversation]);
  const [launchLink, setLaunchLink] = useState<ApplicationLaunchInput["conversationLink"]>();
  useEffect(() => {
    let active = true;
    const accept = (input: unknown) => {
      if (!active || !input || typeof input !== "object" || !("conversationLink" in input)) return;
      const link = (input as ApplicationLaunchInput).conversationLink;
      if (link && Number.isSafeInteger(link.sequence) && parseConversationLink(link.url))
        setLaunchLink((old) => old && old.sequence >= link.sequence ? old : link);
    };
    const stop = platform.window.onInputChanged(accept);
    void platform.window.input().then(accept, () => {});
    return () => {
      active = false;
      stop();
    };
  }, [platform.window]);
  useEffect(() => {
    if (!projectsReady || !launchLink || !claimConversationLinkLaunch(launchLink.sequence)) return;
    const target = parseConversationLink(launchLink.url);
    if (target) void openConversation(target.sessionId, { messageId: target.messageId, link: true });
  }, [launchLink, openConversation, projectsReady]);
  useEffect(() => {
    const open = (event: Event) => {
      const target = parseConversationLink((event as CustomEvent<unknown>).detail);
      if (target) void openConversation(target.sessionId, { messageId: target.messageId, link: true });
    };
    window.addEventListener(openConversationLinkEvent, open);
    return () => window.removeEventListener(openConversationLinkEvent, open);
  }, [openConversation]);
  const onNotificationNavigate = useStableEvent(
    async (value: NotificationNavigation) => {
      if (value.target.type !== "settings") {
        return openConversation(value.target.sessionId, {
          target: value.target,
        });
      }
      routing.current.cancel();
      setRoutingBusy(false);
      setRoutingFailure(undefined);
      if (value.projectId && value.projectId !== projects.snapshot.activeId)
        await projects.perform(async () => {
          await services.projects.select(value.projectId!);
        });
      setNavigation({ ...value, key: Date.now() });
      if (scope !== "recent" && value.projectId) setScope(value.projectId);
    },
  );
  return (
    <>
      <ProjectProjection locale={i18n.language} onSnapshot={receiveProjects} />
      <OperationErrorOverlay />
      {routingFailure && (
        <div className="conversation-source-error" role="alert">
          <DialogNotice>
            {t(
              routingFailure.code === "conflict"
                ? "conversation.sourceConflict"
                : routingFailure.code === "archived"
                  ? "conversation.linkArchived"
                  : routingFailure.code === "message-unavailable"
                    ? "conversation.linkMessageUnavailable"
                    : "conversation.sourceUnavailable",
            )}
            {routingFailure.code !== "archived" && <Button
              onClick={() => {
                void openConversation(routingFailure.sessionId, {
                  ...routingFailure,
                  ...(routingFailure.code === "message-unavailable" ? { messageId: undefined } : {}),
                });
              }}
            >
              {t(routingFailure.code === "message-unavailable" ? "conversation.linkOpenConversation" : "conversation.sourceRetry")}
            </Button>}
          </DialogNotice>
        </div>
      )}
      <ProjectApp
        surfaceCommands={command}
        renderLayout={renderLayout}
        accountKey={accountKey}
        notificationClientId={notificationClientId}
        onNotificationNavigate={onNotificationNavigate}
        modes={modes}
        onModeChange={changeMode}
        projectId={projects.snapshot.activeId}
        projectBusy={!projectsReady || projects.busy}
        openingConversation={openingConversation}
        routingBusy={routingBusy}
        routingFailed={!!routingFailure}
        onCancelNavigation={() => {
          routing.current.cancel();
          setRoutingBusy(false);
          setRoutingFailure(undefined);
          setNavigation(undefined);
        }}
        onNavigationApplied={(key, value) => {
          if (completion.current?.id === key) {
            if (value) setRoutingFailure(undefined);
            completion.current.complete(value);
          }
        }}
        scope={scope}
        projectItems={projects.snapshot.items}
        selectedProjectId={projectState.snapshot?.activeId}
        onScopeChange={changeScope}
        onOpenConversation={(
          item,
          attention,
          messageId,
          expectedProjectId,
          childPanel,
        ) =>
          openConversation(item.id, {
            attention,
            messageId,
            messageMatchText: item.matchedText,
            expectedProjectId,
            childPanel,
          })
        }
        navigation={navigation}
        projectSelector={(variant, request) => (
          <ApplicationContribution
            slot="yomni.app-conversations.project-selector"
            context={{ locale: i18n.language }}
            ownerProps={{
              variant,
              selectedProject: projects.snapshot.activeId,
              onClose: request?.close,
              onProjectAdded: request?.select ?? ((value: string) => {
                setIndependentWorkspace(false);
                setScope(value);
              }),
              onSelectProject: request?.select ?? changeScope,
            }}
          />
        )}
        picker={(
          renderConversations,
          onNew,
          conversationItems,
          statusIds,
          presentation,
        ) => (
          <ApplicationContribution
            slot="yomni.app-conversations.project-navigation"
            fallback={
              <>
                {presentation?.sections?.map(({ id, content }) => <div key={id}>{content}</div>)}
                {presentation?.before}
                {presentation?.after}
              </>
            }
            context={{ locale: i18n.language }}
            ownerProps={{
              ...presentation,
              statusIds,
              conversations: conversationItems,
              revealKey: navigation?.key,
              onProjectAdded: (value: string) => {
                setIndependentWorkspace(false);
                setScope(value);
              },
              selectedProject:
                (modes.active && isWorkspaceSection(modes.active)) ||
                projects.snapshot.activeId === "independent"
                  ? undefined
                  : projects.snapshot.activeId,
              onSelectProject: async (id: string) => {
                if (await changeScope(id)) {
                  const project = modes.entries.find((entry) => entry.item.content.conversationSource === "project");
                  if (project && modes.active && isWorkspaceSection(modes.active))
                    modes.select(project.item.id);
                }
              },
              renderConversations,
              onNew,
            }}
          />
        )}
      />
    </>
  );
}
function ProjectApp({
  surfaceCommands,
  renderLayout,
  accountKey,
  notificationClientId,
  onNotificationNavigate,
  modes,
  onModeChange,
  scope,
  projectItems,
  selectedProjectId,
  onScopeChange,
  onOpenConversation,
  projectId,
  projectBusy,
  picker,
  projectSelector,
  navigation,
  openingConversation,
  routingBusy,
  routingFailed,
  onCancelNavigation,
  onNavigationApplied,
}: {
  surfaceCommands: ApplicationWorkspaceProps["api"]["command"];
  renderLayout: ApplicationWorkspaceProps["renderLayout"];
  accountKey: string;
  notificationClientId: string;
  onNotificationNavigate: (
    value: NotificationNavigation,
  ) => void | Promise<unknown>;
  modes: WorkspaceModes;
  onModeChange: (id: string) => void;
  scope: string;
  projectItems: import("@yomni/contracts").ProjectSnapshot["items"];
  selectedProjectId?: string | undefined;
  onScopeChange: (value: string) => Promise<boolean>;
  onOpenConversation: (
    item: Pick<
      import("@yomni/contracts/conversation-workflow").ConversationWorkflowSummary,
      "id"
    > & { readonly matchedText?: string },
    attention?: boolean,
    messageId?: string,
    expectedProjectId?: string,
    childPanel?: boolean,
  ) => Promise<boolean>;
  openingConversation: React.RefObject<AbortSignal | undefined>;
  routingBusy: boolean;
  routingFailed: boolean;
  onCancelNavigation: () => void;
  onNavigationApplied: (id: number, success: boolean) => void;
  projectId: string;
  projectBusy: boolean;
  picker: (
    renderConversations: (
      id: string,
      request?: { action: "archive" | "hidden" | "select"; key: number },
    ) => React.ReactNode,
    onNew: (id: string) => void,
    items: readonly import("@yomni/contracts/conversation-workflow").ConversationWorkflowSummary[],
    statusIds?: readonly string[],
    presentation?: SidebarProjectPresentation,
  ) => React.ReactNode;
  projectSelector: (
    variant: "inline" | "composer" | "dialog" | "settings" | "rail",
    request?: { close: () => void; select: (id: string) => Promise<boolean> },
  ) => React.ReactNode;
  navigation?: ApplicationNavigation | undefined;
}): React.JSX.Element {
  const workspaceAccount = accountKey;
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const drafts = useComposerDrafts(accountKey);
  const sideConversationClose = useSideConversationClose(accountKey);
  const listProjects = useMemo(
    () => [...projectItems.map((item) => item.id), "independent"],
    [projectItems],
  );
  const modeId = modes.active?.item.id ?? "";
  const projectMode = modes.entries.find((entry) => entry.item.content.conversationSource === "project");
  const inSection = !!projectMode && !!modes.active && isWorkspaceSection(modes.active);
  const [boundContext, setBoundContext] = useState<{
    mode: string;
    handle: string;
    signal: AbortSignal;
    value: WorkspaceModeContext | null;
  }>();
  const modeContexts = useRef(
    new Map<string, { handle: string; value: WorkspaceModeContext }>(),
  );
  const liveContext =
    boundContext?.mode === modeId &&
    boundContext.handle === modes.active?.item.handle &&
    !boundContext.signal.aborted
      ? boundContext
      : undefined;
  const rememberedContext = modeContexts.current.get(modeId);
  const rememberedModeContext =
    rememberedContext?.handle === modes.active?.item.handle
      ? rememberedContext?.value
      : undefined;
  const modeContext = liveContext
    ? (liveContext.value ?? undefined)
    : rememberedModeContext;
  const contextRestoring = !liveContext && !!rememberedModeContext;
  const customMode = !!modeContext;
  const routedSessionId = routingBusy && navigation?.stageConversation &&
    navigation.target.type === "conversation" && !navigation.signal?.aborted && !customMode
      ? navigation.target.sessionId : undefined;
  const composerPreparation = useRef<ComposerPreparation>(null);
  const conversations = useConversations(
    projectId,
    listProjects,
    customMode
      ? {
          key: `${modeId}:${modeContext?.key ?? ""}`,
          executor: modeContext?.executor,
          createConversation: modeContext?.createConversation,
        }
      : undefined,
    accountKey,
    (id, signal) => composerPreparation.current?.prepare(projectId, id, signal),
    routedSessionId,
  );
  const firstSend = useMemo<FirstSendHandoff>(() => ({
    current: undefined,
    activeSession: () => conversations.view.getSnapshot().active?.id,
  }), [accountKey, projectId, conversations.draftGeneration, conversations.view]);
  const openProjectTabDraft = useStableEvent(conversations.openTabDraft);
  const completedNavigation = useRef<number | undefined>(undefined);
  const [issuedNavigation, setIssuedNavigation] = useState(0);
  if (
    navigation?.target.type === "conversation" &&
    navigation.target.sessionId === conversations.active?.id
  )
    completedNavigation.current = navigation.key;
  const conversationNavigationPending = isConversationNavigationPending(
    navigation,
    completedNavigation.current,
  );
  const uiSessionId = scopedUiSession(
    domainProjectId(projectId) ?? "",
    conversations.active,
  );
  const api = useModelProfiles();
  const openFooterConversation = (id: string, messageId?: string) => {
    const item = conversations.items.find((item) => item.id === id);
    return item
      ? onOpenConversation(item, false, messageId)
      : Promise.resolve(false);
  };
  const streamStore = useRunStreamStore(conversations.refresh);
  const runningSessions = useRunningSessions(streamStore);
  const [selection, setSelection] = useGlobalModel(api.enabledProfiles);
  const [, refreshModel] = useState(0);
  const statusScope = (sessionId: string) =>
    JSON.stringify([accountKey, projectId, sessionId, conversations.draftGeneration]);
  const [statusSelections] = useState(() =>
    createStatusSelections(conversations.view.subscribeDock),
  );
  const updateStatusSelection = useStableEvent(
    (sessionId: string, profileId: string, remoteWorkspace: boolean | undefined) => {
      statusSelections.update(statusScope(sessionId), profileId, remoteWorkspace);
    },
  );
  const [settingsPage, setSettingsPage] = useState("");
  const { t, i18n } = useTranslation("core");
  const newProject = projectItems.find((item) => item.id === projectId);
  const [conversationStyle, setConversationStyle] = useSidebarConversationStyle();
  const [projectChoice, setProjectChoice] = useState<{
    select: (id: string) => Promise<boolean>;
  }>();
  const [projectDraftAction, setProjectDraftAction] = useState<{
    projectId: string;
    run: (controller: ComposerDraftController) => Promise<void>;
  }>();
  useEffect(() => {
    if (!projectDraftAction || projectDraftAction.projectId !== projectId || projectBusy || !drafts.ready || drafts.signal.aborted)
      return;
    setProjectDraftAction(undefined);
    const release = drafts.retain();
    void projectDraftAction.run(drafts).catch((error) => {
      console.warn("Unable to start the project draft", error);
      setWorkbenchError(t("conversation.refreshFailed"));
    }).finally(release);
  }, [drafts, projectDraftAction, projectId, projectBusy, t]);
  const [sourceTarget, setSourceTarget] = useState<{
    sessionId: string;
    messageId: string;
    matchText?: string | undefined;
    key: number;
  }>();
  const newDraft = useStableEvent(async (
    targetProject = projectId,
    preserveInput = false,
  ): Promise<boolean> => {
    if (projectBusy || contextRestoring) return false;
    if (liveContext?.value?.newConversation) {
      onCancelNavigation();
      await liveContext.value.newConversation();
      return true;
    }
    const draftProject = domainProjectId(targetProject);
    if (!draftProject) {
      setProjectChoice({ select: (id) => newDraft(id, preserveInput) });
      return false;
    }
    onCancelNavigation();
    if (navigation) completedNavigation.current = navigation.key;
    if (projectId !== draftProject && !(await onScopeChange(draftProject)))
      return false;
    conversations.newDraft(draftProject, preserveInput);
    window.dispatchEvent(new Event("yomni.conversation-created-draft"));
    return true;
  });
  // A project action must never reuse the outgoing section's draft scope.
  const draftTarget = inSection ? selectedProjectId || projectId : projectId;
  const [pendingProjectDraft, setPendingProjectDraft] = useState<string>();
  const newProjectDraft = useStableEvent((id = draftTarget, preserveInput = false) => {
    setSourceTarget(undefined);
    setSettings(null);
    setWorkbench("home");
    if (!inSection || !projectMode) {
      void newDraft(id, preserveInput);
      return;
    }
    onCancelNavigation();
    setPendingProjectDraft(id);
    modes.select(projectMode.item.id);
  });
  useEffect(() => {
    if (pendingProjectDraft === undefined || projectBusy) return;
    setPendingProjectDraft(undefined);
    if (modeId === projectMode?.item.id && !navigation)
      void newDraft(pendingProjectDraft, true);
  }, [pendingProjectDraft, modeId, projectMode?.item.id, navigation, projectBusy, newDraft]);
  function requestProjectForComposer(draft?: ComposerDraft) {
    setProjectChoice({
      select: async (id) => {
        if (!(await newDraft(id, true))) return false;
        if (draft) {
          setProjectDraftAction({
            projectId: id,
            run: async (controller) => {
              const key = composerDraftKey(id);
              const existing = controller.readComposerDraft(key);
              if (existing.input || existing.attachments.length || existing.references?.length || existing.skill || existing.turnAgent) {
                const opened = await openProjectTabDraft();
                if (opened) controller.updateComposerDraft(composerDraftKey(id, opened.id), draft);
              } else {
                controller.updateComposerDraft(key, draft);
              }
            },
          });
        }
        return true;
      },
    });
  }
  useEffect(() => {
    conversations.setArchived(false);
  }, [scope]);
  useEffect(
    () =>
      platform.surfaces.onOpenSettings((value) => {
        if (value.page.startsWith("plugin-details:")) {
          setWorkbenchResource(value.page.slice("plugin-details:".length));
          setWorkbench("plugins");
          setSettings(null);
        } else if (value.page.startsWith("host-")) {
          const target = value.page.slice(5);
          const section = target === "models-embedding" ? "models" : target;
          if (
            [
              "general",
              "theme",
              "models",
              "storage",
              "notifications",
              "accounts",
            ].includes(section)
          ) {
            setSettingsPage(target === "models-embedding" ? "embedding" : "");
            setSettings(section as SettingsSection);
          }
        } else {
          setSettingsPage(value.page);
          setSettings(`plugin:${value.id}`);
        }
      }),
    [],
  );
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [settingsPresentation, setSettingsPresentation] = useState<
    "page" | "modal"
  >(readSettingsPresentation);
  const pageSettings = settings !== null && settingsPresentation === "page";
  const [workbench, setWorkbench] = useState("home");
  const showConversationTabs =
    workbench === "home" && !pageSettings && !customMode;
  const [conversationTabs] = useState(createConversationTabStore);
  const setConversationTabs = conversationTabs.update;
  const [tabTransition, setTabTransition] = useState(false);
  const [agentTerminalDraft, setAgentTerminalDraft] = useState<{
    sessionId: import("@yomni/contracts").SessionId;
    agentId: string;
    model?: import("@yomni/contracts").ModelSelection;
  }>();
  const [agentSetups, setAgentSetups] = useState<ReadonlyMap<string, import("@yomni/contracts").AgentLaunchCatalogItem>>(() => new Map());
  const [terminalSetupSessions, setTerminalSetupSessions] = useState<ReadonlySet<string>>(() => new Set());
  const clearAgentSetup = (id: string) => setAgentSetups((current) => {
    if (!current.has(id)) return current;
    const next = new Map(current);
    next.delete(id);
    return next;
  });
  const tabTransitionLock = useRef(false);
  const tabsPending =
    routingBusy ||
    projectBusy ||
    conversationNavigationPending ||
    conversations.restoring ||
    contextRestoring;
  const activeConversation = conversations.active;
  const activeTabTitle =
    activeConversation?.recordRevision === undefined &&
    activeConversation?.messages.length === 0
      ? undefined
      : activeConversation?.title;
  const activeTabProject = activeConversation?.projectId;
  const activeTabSession = activeConversation?.id;
  useLayoutEffect(() => {
    setConversationTabs([]);
    setAgentSetups(new Map());
    setTerminalSetupSessions(new Set());
  }, [accountKey]);
  useLayoutEffect(() => {
    if (!showConversationTabs || tabsPending || tabTransition) return;
    if (!activeTabSession || terminalSetupSessions.has(activeTabSession) ||
        activeTabProject !== domainProjectId(projectId)) return;
    const tab: ConversationTab = {
      id: activeTabSession,
      sessionId: activeTabSession,
      projectId,
      title: agentSetups.get(activeTabSession)?.name ?? activeTabTitle,
    };
    setConversationTabs((current) => {
      const index = current.findIndex(({ id }) => id === tab.id);
      if (index >= 0)
        return current[index]?.title === tab.title
          ? current
          : current.map((item, position) => (position === index ? tab : item));
      return [...current, tab];
    });
  }, [
    accountKey,
    showConversationTabs,
    tabsPending,
    tabTransition,
    activeTabSession,
    activeTabProject,
    projectId,
    activeTabTitle,
    agentSetups,
    terminalSetupSessions,
  ]);
  useEffect(
    () =>
      services.conversations.onChanged(({ sessionId, deleted }) => {
        if (deleted)
          setConversationTabs((current) =>
            current.filter(({ id }) => id !== sessionId),
          );
      }),
    [services],
  );
  const tabTitles = useMemo(
    () => new Map(conversations.items.map((item) => [item.id, item.title])),
    [conversations.items],
  );
  // WorkbenchPages keeps the chat mounted behind another page. Changing the
  // chat root there would discard the draft editor and reopen its plugin ports
  // twice (on entry and return). Only navigation needs a foreground surface.
  const usesProjectConversationPanes = () =>
    (!modes.active ||
      (modes.active.item.content.layout === "shared" &&
        modes.active.item.content.conversationSource === "project")) &&
    !customMode && (!conversationNavigationPending || !!routedSessionId) &&
    !sourceTarget && !attentionTarget;
  const retainProjectConversations = () =>
    usesProjectConversationPanes() && workbench === "home" && settings === null;
  async function activateConversationTab(tab: ConversationTab): Promise<boolean> {
    if (sourceTarget) setSourceTarget(undefined);
    if (attentionTarget) setAttentionTarget(undefined);
    if (tab.sessionId) {
      if (tab.projectId === projectId) {
        // A shared project mode receives the live session through its own region.
        // Modes with a custom context still route through the whole workspace.
        const opened = await conversations.select(
          tab.sessionId,
          undefined,
          false,
          undefined,
          retainProjectConversations(),
        );
        if (opened && routingFailed) onCancelNavigation();
        return opened;
      }
      return onOpenConversation({ id: tab.sessionId });
    }
    return newDraft(tab.projectId, true);
  }
  function selectSidebarConversation(id: import("@yomni/contracts").SessionId) {
    const item = conversations.items.find((entry) => entry.id === id);
    const tab = !inSection && showConversationTabs && !tabsPending && !tabTransitionLock.current
      ? conversationTabs.getSnapshot().find((entry) => entry.sessionId === id && entry.projectId === projectId)
      : undefined;
    // Another click can arrive before React commits the first busy state.
    // Supersede an open route through the same project selection queue.
    const opening = openingConversation.current;
    if ((!opening || opening.aborted) && item && !item.deletedAt && !item.archived &&
        !item.hidden && !tabTransitionLock.current &&
        (tab || (retainProjectConversations() && conversations.view.canPrepare() &&
          item.projectId === domainProjectId(projectId)))) {
      const target = tab ?? { id, sessionId: id, projectId, title: item.title };
      void activateConversationTab(target).then((opened) => {
        if (opened && !tab)
          setConversationTabs((current) => current.some((entry) => entry.id === id) ? current : [...current, target]);
      });
    } else {
      setSourceTarget(undefined);
      setAttentionTarget(undefined);
      void onOpenConversation(item ?? { id });
    }
    if (workbench !== "home") setWorkbench("home");
    if (settings !== null) setSettings(null);
  }
  const changeConversationTabs = useStableEvent(
    async (
      action: "new" | "select" | "close",
      tab?: ConversationTab,
      model?: import("@yomni/contracts").ModelSelection,
      launchAgentId?: string,
      startInTerminal = false,
      installAgent?: import("@yomni/contracts").AgentLaunchCatalogItem,
    ): Promise<void> => {
      if (tabsPending || tabTransitionLock.current) return;
      if (action === "new" && !customMode && !domainProjectId(projectId)) {
        setProjectChoice({
          select: async (id) => {
            if (!(await newDraft(id, true))) return false;
            setProjectDraftAction({
              projectId: id,
              run: () => changeConversationTabs("new", undefined, model, launchAgentId, startInTerminal, installAgent),
            });
            return true;
          },
        });
        return;
      }
      const activeTabId = conversations.view.getSnapshot().active?.id;
      if (action === "select" && (!tab ||
          (tab.id === activeTabId && !conversations.view.getStage()))) return;
      if (action === "select" && tab?.sessionId && tab.projectId === projectId &&
          retainProjectConversations() && conversations.view.canPrepare()) {
        await activateConversationTab(tab);
        return;
      }
      const showTransition =
        action !== "select" || !tab?.sessionId || tab.projectId !== projectId;
      tabTransitionLock.current = true;
      if (showTransition) setTabTransition(true);
      try {
        if (action === "new") {
          setSourceTarget(undefined);
          setAttentionTarget(undefined);
          const draft = await conversations.openTabDraft(model, launchAgentId);
          if (draft && installAgent)
            setAgentSetups((current) => new Map(current).set(draft.id, installAgent));
          if (draft && startInTerminal && launchAgentId && model)
            setAgentTerminalDraft({ sessionId: draft.id, agentId: launchAgentId, model });
        } else if (tab && action === "select") {
          await activateConversationTab(tab);
        } else if (tab && action === "close") {
          let next: ConversationTab | undefined;
          if (tab.id === activeTabId) {
            const tabs = conversationTabs.getSnapshot();
            const index = tabs.findIndex(({ id }) => id === tab.id);
            next = tabs[index + 1] ?? tabs[index - 1];
            onCancelNavigation();
            setSourceTarget(undefined);
            setAttentionTarget(undefined);
            conversations.newDraft(undefined, true);
          }
          setConversationTabs((current) => current.filter(({ id }) => id !== tab.id));
          clearAgentSetup(tab.id);
          if (next) await activateConversationTab(next);
        }
      } catch (error) {
        console.warn("Conversation tab navigation failed", error);
        setWorkbenchError(t(launchAgentId ? "conversation.tabs.agentLaunchFailed" : "conversation.refreshFailed"));
      } finally {
        tabTransitionLock.current = false;
        if (showTransition) setTabTransition(false);
      }
    },
  );
  const previousModeId = useRef(modeId);
  useEffect(() => {
    const previous = previousModeId.current;
    previousModeId.current = modeId;
    // The first slot snapshot can arrive after the user has opened a page.
    // Only leaving an existing mode should return them to its home view.
    if (!previous || previous === modeId) return;
    setSettings(null);
    setWorkbench("home");
  }, [modeId]);
  const [resourceTarget, setResourceTarget] = useState<{
    value: string;
    projectId?: string | undefined;
  }>();
  const workbenchResource = resourceTarget?.value;
  const resourceProjectId = resourceTarget?.projectId;
  const setWorkbenchResource = (value?: string, projectId?: string) =>
    setResourceTarget(value === undefined ? undefined : { value, projectId });
  const [workbenchError, setWorkbenchError] = useState("");
  // Navigation lists application contributions. The opened workbench receives
  // the current project/session separately; changing chats must not clear it.
  const publishedWorkbenches = useUiSlotDirectory("yomni.app-conversations.workbenches", {
    projectId: null,
    sessionId: "",
  });
  const [workbenches, setWorkbenches] = useState<readonly PluginUiDescriptor[]>(
    [],
  );
  useEffect(() => {
    const available = publishedWorkbenches
      .filter(
        (item) =>
          !item.conversationView ||
          item.conversationView.placement === "workbench",
      )
      .sort(
        (a, b) =>
          (a.workbench?.order ?? 0) - (b.workbench?.order ?? 0) ||
          a.id.localeCompare(b.id),
      );
    setWorkbenches(available);
    setWorkbench((current) =>
      current === "home" ||
      nativeWorkbenchPages.includes(current) ||
      available.some((item) => item.id === current)
        ? current
        : "home",
    );
  }, [publishedWorkbenches]);
  const navigationIds = [
    ...[
      ...workbenches.map((item) => ({
        id: item.id,
        order: item.workbench?.order ?? 0,
      })),
      { id: AUTOMATION_OVERVIEW_PAGE, order: -95 },
    ]
      .sort((first, second) =>
        first.order - second.order || first.id.localeCompare(second.id),
      )
      .map((item) => item.id),
    "plugins",
    "connectors",
  ];
  const navigationLayout = useNavigationLayout(navigationIds);
  const [toolsExpanded, setToolsExpanded] = useState(() => {
    const saved = localStorage.getItem("yomni.sidebar.tools-expanded");
    return saved === null ? !!localStorage.getItem("yomni.sidebar.navigation-layout") : saved === "true";
  });
  const navigationEntry = (id: string) => {
    if (id === AUTOMATION_OVERVIEW_PAGE)
      return {
        id,
        label: t("automationOverview.title"),
        icon: <Gauge size={15} selected={workbench === id} />,
      };
    const item = workbenches.find((value) => value.id === id);
    const Icon = item
      ? workbenchIcon(item)
      : id === "connectors"
        ? Plug
        : Blocks;
    return {
      id,
      label: item
        ? workbenchTitle(item, i18n.language)
        : id === "connectors"
          ? t("connectors.title", { defaultValue: "Connectors" })
          : t("plugins.title"),
      icon: <Icon size={15} selected={workbench === id} />,
    };
  };
  const availableNavigation = new Set(navigationIds);
  const navigationNodes = (zone: "top" | "bottom"): SidebarNavigationNode[] =>
    navigationLayout.layout[zone].flatMap((node): SidebarNavigationNode[] => {
      if (node.kind === "entry")
        return availableNavigation.has(node.id)
          ? [navigationEntry(node.id)]
          : [];
      const items = node.entries
        .filter((id) => availableNavigation.has(id))
        .map(navigationEntry);
      return items.length
        ? [{ id: node.id, label: node.name, collapsed: node.collapsed, items }]
        : [];
    });
  const topNavigation = navigationNodes("top");
  const bottomNavigation = navigationNodes("bottom");
  const navigationGroups = (["top", "bottom"] as const).flatMap((zone) =>
    navigationNodes(zone)
      .filter((node): node is SidebarNavigationGroup => "items" in node)
      .map((node) => ({ ...node, zone })),
  );
  const sidebarWorkbenchIds = [...topNavigation, ...bottomNavigation].flatMap(
    (node) => ("items" in node ? node.items.map((item) => item.id) : [node.id]),
  );
  const renderNavigation = (zone: "top" | "bottom") => (
    <SidebarNavigation
      zone={zone}
      disclosure={zone==="top"?{limit:1,pinned:["plugins"],expanded:toolsExpanded,onChange:(expanded)=>{localStorage.setItem("yomni.sidebar.tools-expanded",String(expanded)); setToolsExpanded(expanded);}}:undefined}
      nodes={zone === "top" ? topNavigation : bottomNavigation}
      groups={navigationGroups}
      className={
        zone === "top"
          ? "app-sidebar-workbenches"
          : "app-sidebar-bottom-navigation"
      }
      activeId={settings ? "settings" : workbench}
      onSelect={openWorkbenchNavigation}
      onDrop={navigationLayout.move}
      onRename={navigationLayout.rename}
      onToggle={navigationLayout.toggle}
      onDissolve={navigationLayout.dissolve}
    />
  );
  const managementRequest = useRef(0);
  const overviewScope = automationOverviewScope(projectId, scope);
  const workbenchScopeKey = JSON.stringify([
    accountKey,
    projectId,
    overviewScope.workspaceId,
    modeId,
  ]);
  const currentWorkbenchScope = useRef({ key: workbenchScopeKey });
  if (currentWorkbenchScope.current.key !== workbenchScopeKey)
    currentWorkbenchScope.current = { key: workbenchScopeKey };
  const openWorkbenchNavigation = (id: string) => {
    managementRequest.current++;
    setWorkbench(id);
    if (nativeWorkbenchPages.includes(id) || resourceProjectId !== undefined)
      setWorkbenchResource(undefined);
    setSettings(null);
  };
  const openWorkbenchResource = useStableEvent(
    async (
      sourceProjectId: string | undefined,
      destination: AutomationOverviewEntry["manage"],
      overview = false,
    ) => {
      if (overview && sourceProjectId !== overviewScope.projectId) return false;
      const request = ++managementRequest.current;
      const currentScope = currentWorkbenchScope.current;
      const available = await scopedPlugins(
        sourceProjectId,
        undefined,
      ).uiSlotDirectory("yomni.app-conversations.workbenches");
      const descriptor = available.find(
        ({ id, owner }) =>
          id === destination.workbenchId && owner === destination.owner,
      );
      if (
        !descriptor ||
        request !== managementRequest.current ||
        currentScope !== currentWorkbenchScope.current
      )
        return false;
      setWorkbenches((items) => [
        ...items.filter((item) => item.id !== descriptor.id),
        descriptor,
      ]);
      setWorkbenchResource(
        destination.resource,
        overview ? overviewScope.workspaceId : undefined,
      );
      setWorkbench(descriptor.id);
      setSettings(null);
      setWorkbenchError("");
      return true;
    },
  );
  const activeWorkbench = workbenches.find((item) => item.id === workbench);
  const builtinWorkbenchPage =
    nativeWorkbenchPages.includes(workbench) && !pageSettings;
  const scopedResource =
    resourceProjectId === undefined ||
    resourceProjectId === overviewScope.workspaceId;
  const workspaceResource = scopedResource ? workbenchResource : undefined;
  const workbenchProjectId =
    (scopedResource ? resourceProjectId : undefined) ?? projectId;
  const pageTarget = workbenchPageTarget({
    workbench,
    resource: workspaceResource,
    descriptor: activeWorkbench,
    sessionId: uiSessionId,
    settings,
    settingsPage,
    settingsPresentation,
  });
  const pageScopeKey = JSON.stringify([
    accountKey,
    workbench === AUTOMATION_OVERVIEW_PAGE
      ? overviewScope.projectId
      : domainProjectId(workbenchProjectId),
    modeId,
  ]);
  type Route = {
    projectId: string;
    workbench: string;
    resource: string | undefined;
    resourceProjectId: string | undefined;
    settings: SettingsSection | null;
    sessionId: string | undefined;
  };
  const history = useRef<{ entries: Route[]; index: number; replay?: Route }>({
    entries: [],
    index: -1,
  });
  const crossProjectReplay = useRef<Route | undefined>(undefined);
  const route: Omit<Route, "sessionId"> = {
    projectId,
    workbench,
    resource: workbenchResource,
    resourceProjectId,
    settings,
  };
  const routeKey = JSON.stringify(route);
  useEffect(() => {
    const target = crossProjectReplay.current;
    if (!target || target.projectId !== projectId) return;
    if (
      target.workbench !== "home" &&
      !nativeWorkbenchPages.includes(target.workbench) &&
      !workbenches.some((item) => item.id === target.workbench)
    )
      return;
    crossProjectReplay.current = undefined;
    void (async () => {
      if (target.sessionId) {
        if (
          !(await onOpenConversation({
            id: target.sessionId as import("@yomni/contracts").SessionId,
          }))
        )
          return;
      } else {
        conversations.newDraft();
        window.dispatchEvent(new Event("yomni.conversation-created-draft"));
      }
      setWorkbench(target.workbench);
      setWorkbenchResource(target.resource, target.resourceProjectId);
      setSettings(target.settings);
    })().catch((cause) => {
      delete history.current.replay;
      setWorkbenchError(String(cause));
    });
  }, [projectId, workbenches]);
  useEffect(() => {
    let lastControls = "";
    const recordRoute = () => {
      const next: Route = {
        ...route,
        sessionId: conversations.view.getSnapshot().active?.id,
      };
      const key = JSON.stringify(next);
      const state = history.current;
      if (state.replay) {
        if (JSON.stringify(state.replay) !== key) return;
        delete state.replay;
      } else if (JSON.stringify(state.entries[state.index]) !== key) {
        state.entries = [...state.entries.slice(0, state.index + 1), next].slice(-100);
        state.index = state.entries.length - 1;
      }
      const controls = {
        back: state.index > 0,
        forward: state.index < state.entries.length - 1,
        sidebar: !pageSettings,
      };
      const controlsKey = JSON.stringify(controls);
      if (controlsKey !== lastControls) {
        lastControls = controlsKey;
        window.dispatchEvent(new CustomEvent("yomni.navigation-state", { detail: controls }));
      }
    };
    recordRoute();
    return conversations.view.subscribeScoped(recordRoute);
  }, [routeKey, pageSettings, conversations.active?.id]);
  useEffect(() => {
    const move = (delta: number) => {
      const state = history.current,
        index = state.index + delta,
        target = state.entries[index];
      if (!target || state.replay) return;
      state.index = index;
      state.replay = target;
      void (async () => {
        if (target.sessionId) {
          if (
            !(await onOpenConversation({
              id: target.sessionId as import("@yomni/contracts").SessionId,
            }))
          )
            throw new Error("Conversation source unavailable");
          setWorkbench(target.workbench);
          setWorkbenchResource(target.resource, target.resourceProjectId);
          setSettings(target.settings);
          return;
        }
        if (target.projectId !== projectId) {
          crossProjectReplay.current = target;
          if (!(await onScopeChange(target.projectId)))
            throw new Error("Project unavailable");
          return;
        }
        conversations.newDraft();
        window.dispatchEvent(new Event("yomni.conversation-created-draft"));
        setWorkbench(target.workbench);
        setWorkbenchResource(target.resource, target.resourceProjectId);
        setSettings(target.settings);
      })().catch((cause) => {
        delete state.replay;
        crossProjectReplay.current = undefined;
        setWorkbenchError(String(cause));
      });
    };
    const back = () => move(-1),
      forward = () => move(1);
    window.addEventListener("yomni.navigate-back", back);
    window.addEventListener("yomni.navigate-forward", forward);
    return () => {
      window.removeEventListener("yomni.navigate-back", back);
      window.removeEventListener("yomni.navigate-forward", forward);
    };
  }, [
    projectId,
    conversations.select,
    conversations.newDraft,
    onOpenConversation,
  ]);
  const consumedNavigation = useRef<number | undefined>(undefined);
  const [attentionTarget, setAttentionTarget] = useState<{
    sessionId: string;
    key: number;
  }>();
  const prefetchOpenTab = useStableEvent(conversations.prefetchOpenTab);
  const prefetchTabs = retainProjectConversations() && showConversationTabs && !tabsPending && !tabTransition;
  useEffect(() => {
    if (!prefetchTabs) return;
    const view = conversations.view;
    let cancel: (() => void) | undefined;
    let selected: string | undefined;
    const schedule = () => {
      const active = view.getSnapshot().active;
      const next = active && conversationTabs.getSnapshot().find(
        (tab) => tab.projectId === projectId && tab.sessionId && tab.id !== active.id,
      )?.sessionId;
      if (next === selected) return;
      cancel?.();
      cancel = undefined;
      selected = undefined;
      if (!next || !active || !view.isReady(active)) return;
      selected = next;
      const controller = new AbortController();
      const idle = window.requestIdleCallback(() => {
        if (!document.hidden) void prefetchOpenTab(next, controller.signal).catch(() => {});
      });
      cancel = () => {
        window.cancelIdleCallback(idle);
        controller.abort();
      };
    };
    const stopReady = view.subscribeReady(schedule);
    const stopTabs = conversationTabs.subscribe(schedule);
    const stopSelection = view.subscribeScoped(schedule);
    schedule();
    return () => {
      stopReady();
      stopTabs();
      stopSelection();
      cancel?.();
    };
  }, [conversations.view, conversationTabs, projectId, prefetchTabs, prefetchOpenTab]);
  const [sidebarManuallyCollapsed, setSidebarManuallyCollapsed] =
    useState(false);
  const [sidebarDragWidth, setSidebarDragWidth] = useState<number | null>(null);
  const shortcuts = useInputPreferences();
  const [rail, setRail] = useState(()=>localStorage.getItem("yomni.sidebar.rail")==="true");
  const toggleRail=()=>{ localStorage.setItem("yomni.sidebar.rail",String(!rail)); setRail(!rail); };
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const stored = Number(localStorage.getItem("yomni.sidebar.width"));
    // Previous builds persisted their 232px default as soon as the sidebar mounted.
    return leftSidebarWidth(stored === 232 || !stored ? LEFT_SIDEBAR_DEFAULT_WIDTH : stored);
  });
  const shellRef = useRef<HTMLDivElement>(null);
  const [shellWidth, setShellWidth] = useState(Infinity);
  useEffect(() => {
    const element = shellRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setShellWidth(element.getBoundingClientRect().width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const visibleSidebarWidth = leftSidebarWidth(sidebarWidth, shellWidth);
  const sidebarVisibility = useResponsivePanelVisibility(
    !sidebarManuallyCollapsed,
    shellWidth <= LEFT_SIDEBAR_COLLAPSE_WIDTH,
  );
  const sidebarCollapsed = !sidebarVisibility.visible;
  const setSidebarCollapsed = useStableEvent(
    (value: boolean | ((current: boolean) => boolean)) => {
      const collapsed =
        typeof value === "function" ? value(sidebarCollapsed) : value;
      setSidebarManuallyCollapsed(collapsed);
      if (!collapsed) sidebarVisibility.reveal();
    },
  );
  useEffect(() => {
    localStorage.setItem("yomni.sidebar.width", String(sidebarWidth));
  }, [sidebarWidth]);
  const unread = useConversationUnread();
  const unreadCount = conversations.items.filter(
    (item) =>
      unread.has(item.id) && !item.archived && !item.hidden && !item.deletedAt,
  ).length;
  useEffect(() => {
    void platform.window.setBadgeCount(unreadCount).catch((error) => {
      console.warn("Taskbar unread sync failed", error);
    });
  }, [unreadCount]);

  useEffect(() => {
    if (
      !navigation ||
      (navigation.projectId && navigation.projectId !== projectId)
    )
      return;
    if (consumedNavigation.current === navigation.key) return;
    if (navigation.resolving) return;
    if (navigation.signal?.aborted) return;
    if (navigation.route && navigation.route.modeId !== modeId) return;
    if (
      navigation.route?.contextKey !== undefined &&
      modeContext?.key !== navigation.route.contextKey
    )
      return;
    consumedNavigation.current = navigation.key;
    if (navigation.target.type === "settings") {
      if (navigation.target.section === "plugins") {
        setWorkbenchResource(undefined);
        setWorkbench("plugins");
        setSettings(null);
      } else {
        setSettings(navigation.target.section);
      }
      return;
    }
    const target = navigation.target;
    setAttentionTarget(
      navigation.attention
        ? { sessionId: target.sessionId, key: navigation.key }
        : undefined,
    );
    const surface = navigation.route?.surface;
    if (surface?.descriptor.slot === "yomni.ui.workbench") {
      setWorkbenches((items) => [
        ...items.filter((item) => item.id !== surface.descriptor.id),
        surface.descriptor,
      ]);
      setWorkbenchResource(surface.resource);
      setWorkbench(surface.descriptor.id);
    } else setWorkbench("home");
    setSettings(null);
    setSourceTarget(
      navigation.messageId
        ? {
            sessionId: target.sessionId,
            messageId: navigation.messageId,
            matchText: navigation.messageMatchText,
            key: navigation.key,
          }
        : undefined,
    );
    void conversations
      .select(
        target.sessionId as import("@yomni/contracts").SessionId,
        navigation.signal,
        false,
        navigation.takeConversation?.() ?? undefined,
        !!routedSessionId && retainProjectConversations(),
      )
      .then((selected) => {
        if (navigation.signal?.aborted) return;
        if (selected) setIssuedNavigation(navigation.key);
        else onNavigationApplied(navigation.key, false);
      })
      .catch(() => onNavigationApplied(navigation.key, false));
    if (target.type === "panel" && !navigation.deferPanel)
      window.dispatchEvent(
        new CustomEvent("yomni.notification-panel", {
          detail: { ...target, signal: navigation.signal },
        }),
      );
  }, [navigation, projectId, modeId, modeContext?.key]);
  useEffect(() => {
    if (
      !navigation ||
      navigation.target.type === "settings" ||
      navigation.signal?.aborted ||
      issuedNavigation !== navigation.key
    )
      return;
    if (conversations.active?.id === navigation.target.sessionId) {
      completedNavigation.current = navigation.key;
      onNavigationApplied(navigation.key, true);
    } else if (conversations.error) onNavigationApplied(navigation.key, false);
  }, [
    navigation,
    issuedNavigation,
    conversations.active?.id,
    conversations.error,
  ]);
  useEffect(() => {
    const toggleSidebar = () => setSidebarCollapsed((value) => !value);
    const newConversation = () => newProjectDraft();
    const openSettings = (event: Event) => {
      const pluginId = (event as CustomEvent<{ pluginId?: string }>).detail
        ?.pluginId;
      setSettings(pluginId ? `plugin:${pluginId}` : "general");
    };
    window.addEventListener("yomni.toggle-sidebar", toggleSidebar);
    window.addEventListener("yomni.new-conversation", newConversation);
    window.dispatchEvent(new Event("yomni.shell-ready"));
    window.addEventListener("yomni.open-settings", openSettings);
    return () => {
      window.removeEventListener("yomni.toggle-sidebar", toggleSidebar);
      window.removeEventListener("yomni.new-conversation", newConversation);
      window.removeEventListener("yomni.open-settings", openSettings);
    };
  }, [newProjectDraft]);
  const sidebarVisible =
    !pageSettings && !(sidebarCollapsed && sidebarDragWidth === null);
  const detailedSidebar = conversationStyle === "cards";
  const sidebarWorktrees = useSidebarWorktrees(projectItems, conversations.items, sidebarVisible && detailedSidebar);
  const showActivityBar = !pageSettings && !sidebarVisible;
  const modeLifetime = useRef<
    { key: string; controller: AbortController; users: number } | undefined
  >(undefined);
  const modeHandle = modes.active?.item.handle ?? "";
  if (!modeLifetime.current || modeLifetime.current.key !== modeHandle) {
    modeLifetime.current?.controller.abort();
    modeLifetime.current = {
      key: modeHandle,
      controller: new AbortController(),
      users: 0,
    };
  }
  const lifetime = modeLifetime.current;
  const modeController = lifetime.controller;
  useEffect(() => {
    lifetime.users++;
    const stop = modes.active?.mount.onDispose(() => modeController.abort());
    return () => {
      stop?.();
      lifetime.users--;
      void Promise.resolve().then(() => {
        if (!lifetime.users) modeController.abort();
      });
    };
  }, [modes.active?.mount, lifetime, modeController]);
  const openModeConversation = useStableEvent(async (id: string) => {
    modeController.signal.throwIfAborted();
    if (
      !(await onOpenConversation({
        id: id as import("@yomni/contracts").SessionId,
      }))
    )
      throw new Error(
        "Couldn't open the conversation source. Retry the navigation.",
      );
  });
  const openModeFile = useStableEvent(async (path: string) => {
    modeController.signal.throwIfAborted();
    if (
      /^(?:[A-Za-z]:|[\\/])/.test(path) ||
      path.includes("\0") ||
      path
        .split(/[\\/]/)
        .some((part) => part === ".." || part.toLowerCase() === ".git")
    )
      throw new Error("Expected a workspace-relative path");
    const sessionId = conversations.view.getSnapshot().active?.id;
    const workspace = await conversationWorkspace(projectId, sessionId);
    const result = await scopedCommands(
      projectId,
      sessionId,
    ).execute({
      id: "yomni.files.open",
      input: { path },
      ...(workspace.path ? { workspacePath: workspace.path } : {}),
      locale: i18n.language,
    });
    if (
      !result ||
      typeof result !== "object" ||
      !("opened" in result) ||
      !result.opened
    )
      throw new Error("No file viewer is available");
  });
  const openModeSettings = useStableEvent((page?: string) => {
    modeController.signal.throwIfAborted();
    if (page?.startsWith("host-")) {
      const requested = page.slice(5);
      const section = requested === "models-embedding" ? "models" : requested;
      if (
        ![
          "general",
          "theme",
          "models",
          "storage",
          "notifications",
          "accounts",
        ].includes(section)
      )
        throw new Error("Settings page is unavailable");
      setSettings(section as SettingsSection);
      setSettingsPage(requested === "models-embedding" ? "embedding" : "");
    } else if (
      page &&
      ![
        "general",
        "theme",
        "models",
        "storage",
        "notifications",
        "accounts",
      ].includes(page)
    ) {
      setSettings(`plugin:${modes.active?.item.owner ?? ""}`);
      setSettingsPage(page);
    } else {
      setSettings((page ?? "models") as SettingsSection);
      setSettingsPage("");
    }
  });
  const bindModeContext = (value: WorkspaceModeContext | null) => {
    if (value)
      modeContexts.current.set(modeId, {
        handle: modeHandle,
        value: {
          key: value.key,
          executor: value.executor,
          defaultSelection: value.defaultSelection,
        },
      });
    else modeContexts.current.delete(modeId);
    return {
      mode: modeId,
      handle: modeHandle,
      signal: modeController.signal,
      value,
    };
  };
  const updateModeContext = useStableEvent(
    (value: WorkspaceModeContext | null) => {
      if (modeController.signal.aborted) return;
      setBoundContext(bindModeContext(value));
    },
  );
  const openModeDraft = useStableEvent(
    (options?: { preserveInput?: boolean }) => {
      modeController.signal.throwIfAborted();
      onCancelNavigation();
      setWorkbench("home");
      setSourceTarget(undefined);
      setSettings(null);
      conversations.newDraft(undefined, options?.preserveInput);
      window.dispatchEvent(new Event("yomni.conversation-created-draft"));
    },
  );
  // Sidebar controllers use their own contribution handle even when another
  // controller owns the main view. All listeners end with the view lifetime.
  function modeClient(entry: WorkspaceModes["active"]): Pick<
    PluginWorkspaceModeProps["api"],
    "signal" | "command" | "openConversation" | "onChanged"
  > {
    const { signal } = modeController;
    return {
      signal,
      command: {
        execute: async <T,>(command: string, input: unknown) => {
          signal.throwIfAborted();
          if (!entry) throw new Error("Workspace mode unavailable");
          return entry.mount.invoke(entry.item, { command, input }) as Promise<T>;
        },
      },
      openConversation: async (id) => {
        signal.throwIfAborted();
        await openModeConversation(id);
      },
      onChanged: (listener) => {
        signal.throwIfAborted();
        const stopUi = observePluginChanges((event) => {
          if (!event.owner || event.owner === entry?.item.owner)
            listener();
        });
        const stopConversations = services.conversations.onChanged(() =>
          listener(),
        );
        const stop = () => {
          stopUi();
          stopConversations();
          signal.removeEventListener("abort", stop);
        };
        signal.addEventListener("abort", stop, { once: true });
        return stop;
      },
    };
  }
  const workspaceApi = useMemo<
    PluginWorkspaceModeProps<React.ReactNode>["api"]
  >(
    () => ({
      ...modeClient(modes.active),
      newDraft: openModeDraft,
      openSettings: (page) => {
        modeController.signal.throwIfAborted();
        openModeSettings(page);
      },
      openFile: async (path) => {
        modeController.signal.throwIfAborted();
        await openModeFile(path);
      },
      openPanel: async () => {
        throw new Error("Panel navigation is not mounted");
      },
      setContext: (value) => {
        if (!modeController.signal.aborted) updateModeContext(value);
      },
      selectExecutor: (executor) => {
        modeController.signal.throwIfAborted();
        setBoundContext((current) =>
          bindModeContext({
            ...(current?.mode === modeId && !current.signal.aborted
              ? (current.value ?? { key: modeId })
              : (rememberedModeContext ?? { key: modeId })),
            executor: executor ?? undefined,
          }),
        );
      },
      setDefaultSelection: (defaultSelection) => {
        modeController.signal.throwIfAborted();
        setBoundContext((current) =>
          bindModeContext({
            ...(current?.mode === modeId && !current.signal.aborted
              ? (current.value ?? { key: modeId })
              : (rememberedModeContext ?? { key: modeId })),
            defaultSelection: defaultSelection ?? undefined,
          }),
        );
      },
    }),
    [
      modeHandle,
      modeController,
      openModeConversation,
      openModeDraft,
      openModeSettings,
      openModeFile,
      updateModeContext,
    ],
  );
  const inactiveApis = useMemo(() => {
    const result = new Map<string, PluginWorkspaceModeProps["api"]>();
    const inactive = (): never => {
      throw new Error("Activate this workspace section first");
    };
    for (const entry of modes.entries.filter(isWorkspaceSection)) {
      result.set(entry.item.handle, {
        ...modeClient(entry),
        newDraft: inactive,
        openSettings: inactive,
        openFile: inactive,
        openPanel: inactive,
        setContext: inactive,
        selectExecutor: inactive,
        setDefaultSelection: inactive,
      });
    }
    return result;
  }, [modes.entries, modeController, services, openModeConversation]);
  const publicProfiles = useMemo(
    () =>
      api.enabledProfiles.map(
        ({ headers: _headers, baseUrl: _baseUrl, connection, ...profile }) => ({
          ...profile,
          baseUrl: "",
          ...(connection
            ? {
                connection:
                  connection.kind === "account"
                    ? { kind: "account" as const, accountId: "" }
                    : connection.kind === "agent"
                      ? {
                          kind: "agent" as const,
                          adapterId: connection.adapterId,
                          instanceId: "",
                        }
                      : connection,
              }
            : {}),
        }),
      ),
    [api.enabledProfiles],
  );
  const modeSwitcher = useMemo(
    () => (
      <WorkspaceModePicker
        entries={modes.entries}
        active={modes.active}
        onSelect={onModeChange}
        locale={i18n.language}
      />
    ),
    [modes.entries, modes.active, onModeChange, i18n.language],
  );
  // UI supplied to another plugin keeps its owner's translation namespace.
  const nativeContent = (children: React.ReactNode) => (
    <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
  );
  const modeProps = (
    active: ConversationWorkflowSnapshot | null,
  ): PluginWorkspaceModeProps<React.ReactNode> => ({
    api: workspaceApi,
    snapshot: {
      view:
        settings !== null
          ? "settings"
          : activeWorkbench || builtinWorkbenchPage
            ? "workbench"
            : "conversation",
      accountKey: workspaceAccount,
      ...(domainProjectId(projectId)
        ? { projectId: domainProjectId(projectId) }
        : {}),
      sessionId: active?.id,
      locale: i18n.language,
      selection,
      models: publicProfiles,
      conversation: active
        ? {
            id: active.id,
            ...(active.projectId ? { projectId: active.projectId } : {}),
            title: active.title,
            updatedAt: active.updatedAt,
            ...(active.workspaceBinding
              ? { workspaceBinding: active.workspaceBinding }
              : {}),
          }
        : undefined,
      context: modeContext,
      navigation:
        navigation && !navigation.resolving &&
        (!navigation.route || navigation.route.modeId === modeId) &&
        navigation.target.type !== "settings" &&
        !navigation.signal?.aborted
          ? {
              id: navigation.key,
              ...domainUiRequest({
                projectId: navigation.projectId ?? projectId,
              }),
              sessionId: navigation.target.sessionId,
              contextKey: navigation.route?.contextKey,
            }
          : undefined,
    },
    modeSwitcher,
    accountFooter: nativeContent(
      <ApplicationPlatformProvider platform={platform}>
        <div className="app-sidebar-navigation-footer">
          <SidebarFooter
            openConversation={openFooterConversation}
            projectId={domainProjectId(projectId)}
            sessionId={scopedUiSession(domainProjectId(projectId) ?? "", active)}
            onSettings={setSettings}
          />
        </div>
      </ApplicationPlatformProvider>,
    ),
    defaultLayout,
    renderLayout: renderSharedLayout,
    renderNativeConversation,
    renderConversationList: (options) =>
      nativeContent(
        <ApplicationPlatformProvider platform={platform}>
          <NativeConversationList {...options} detailed={detailedSidebar} worktrees={sidebarWorktrees} />
        </ApplicationPlatformProvider>,
      ),
  });
  const settingsConversation = conversations.active;
  const renderSettings = () => (
    <SettingsPage
      projectActions={nativeContent(
        <ApplicationPlatformProvider platform={platform}>
          {projectSelector("settings")}
        </ApplicationPlatformProvider>,
      )}
      onPresentationChange={setSettingsPresentation}
      onClose={() => setSettings(null)}
      initialPage={settingsPage}
      projectId={projectId}
      section={settings}
      sessionId={conversations.active?.id}
      onSectionChange={(section: string) => {
        setSettingsPage("");
        setSettings(section);
      }}
      onBack={() => setSettings(null)}
      profiles={api.profiles}
      onProfilesChanged={api.refresh}
      currentModel={settingsConversation ? conversationModel(settingsConversation, selection) : undefined}
      onCurrentModelChange={settingsConversation && !conversationModelLocked(settingsConversation) ? (value: import("@yomni/contracts").ModelSelection) => {
        saveConversationModel(settingsConversation, value);
        refreshModel((current) => current + 1);
      } : undefined}
    />
  );
  const openScopedConversation = useStableEvent((id: string, messageId?: string) =>
    onOpenConversation(
      { id: id as import("@yomni/contracts").SessionId },
      undefined,
      messageId,
      projectId,
      true,
    ),
  );
  const scopeConversationPane = (sessionId: string, pane: React.ReactNode) => (
    <PluginUiProvider
      accountKey={accountKey}
      projectId={projectId}
      resolveProjectId={domainProjectId}
      sessionId={sessionId}
      discoverTools={runningSessions.has(sessionId)}
      actions={pluginUiActions}
      openConversation={openScopedConversation}
    >
      <ConversationSlots>{pane}</ConversationSlots>
    </PluginUiProvider>
  );
  const renderConversationPane = (
    { active, generation }: ConversationView,
    presentation: NativeConversationPresentation<React.ReactNode>,
    retained = false,
  ) => {
    const currentProject = projectItems.find((item) => item.id === (active?.projectId ?? projectId));
    const sessionId = scopedUiSession(domainProjectId(projectId) ?? "", active);
    const selectedTabId = active?.id ?? "";
    // Prepare all controls inside the inert destination. Clearing the busy state
    // after promotion must not change the number or positions of toolbar actions.
    const resolvedDestination = retained && active && routedSessionId === active.id &&
      !navigation?.resolving && !routingFailed && active.projectId === domainProjectId(projectId);
    const renderTabs = showConversationTabs && !presentation.contextKey
      ? (submissionPending: boolean, composerSelection: import("@yomni/contracts").ModelSelection, canHandoff: boolean, surfaceActionTarget: HTMLElement | null) => (
                <ConversationTabs
                  surfaceCommands={surfaceCommands}
                  activeId={selectedTabId}
                  tabStore={conversationTabs}
                  titles={tabTitles}
                  preview={retained && active && !terminalSetupSessions.has(active.id)
                    ? { id: active.id, sessionId: active.id, projectId, title: active.title }
                    : undefined}
                  projectIds={listProjects}
                  profiles={api.enabledProfiles}
                  preferredModel={composerSelection}
                  savedModel={active?.modelSelection}
                  canHandoff={canHandoff || (active?.messages.length === 0 && !submissionPending)}
                  surfaceActionTarget={surfaceActionTarget}
                  onAgentReturned={async () => {
                    await conversations.refresh();
                    setWorkbenchError("");
                  }}
                  onPrepareAgentConversation={async (sessionId) => {
                    if (active?.id === sessionId && !active.messages.length)
                      await conversationApi.update(sessionId, {});
                  }}
                  onModelSettings={() => setSettings("models")}
                  onAgentSettings={() => setSettings("agent-launch")}
                  onAgentLaunchError={() => setWorkbenchError(t("conversation.tabs.agentLaunchFailed"))}
                  localAgentLaunch={!(active?.workspaceBinding?.path ?? newProject?.path)?.startsWith("ssh://")}
                  historyNavigationKey={navigation?.target.type === "conversation" &&
                    navigation.target.sessionId === active?.id && !navigation.resolving && !navigation.signal?.aborted
                    ? navigation.key : undefined}
                  disabled={(!resolvedDestination && tabsPending) || tabTransition || submissionPending}
                  closeDisabled={(!resolvedDestination && tabsPending) || tabTransition}
                  onNew={(model, launchAgentId) =>
                    void changeConversationTabs("new", undefined, model, launchAgentId)
                  }
                  onInstallAgent={(agent) =>
                    void changeConversationTabs("new", undefined, undefined, agent.id, false, agent)
                  }
                  agentTerminalDraft={agentTerminalDraft}
                  onAgentTerminalDraftConsumed={(sessionId) => setAgentTerminalDraft((draft) =>
                    draft?.sessionId === sessionId ? undefined : draft)}
                  onReplaceSetupTab={(sessionId) => {
                    setTerminalSetupSessions((current) => new Set(current).add(sessionId));
                    setConversationTabs((current) => current.filter(({ id }) => id !== sessionId));
                  }}
                  onNewAgentTerminal={(agentId, model) => {
                    void changeConversationTabs("new", undefined, model, agentId, true);
                  }}
                  onHistory={(item) => void onOpenConversation(item, undefined, item.matchedMessageId)}
                  onSelect={(tab) => void changeConversationTabs("select", tab)}
                  onClose={(tab) => void changeConversationTabs("close", tab)}
                  onReorder={(id, target, edge) => {
                    if (id === target) return;
                    setConversationTabs((current) => {
                      const moved = current.find((tab) => tab.id === id);
                      const remaining = current.filter((tab) => tab.id !== id);
                      const index = remaining.findIndex((tab) => tab.id === target);
                      if (!moved || index < 0) return current;
                      remaining.splice(index + (edge === "after" ? 1 : 0), 0, moved);
                      return remaining;
                    });
                  }}
                />
        ) : undefined;
    const setup = active && agentSetups.get(active.id);
    const pane = setup && active && renderTabs ? (
        <div className="workspace">
          <div className="topbar conversation-tab-topbar">{renderTabs(false, selection, false, null)}</div>
          <AgentInstallView
            key={active.id}
            agent={setup}
            profiles={api.enabledProfiles}
            preferredModel={selection}
            terminalAvailable={!!domainProjectId(projectId)}
            onChat={(model) => {
              saveConversationModel(active, model);
              clearAgentSetup(active.id);
            }}
            onTerminal={(agentId) => {
              setAgentTerminalDraft({ sessionId: active.id, agentId });
              clearAgentSetup(active.id);
            }}
            onSettings={() => setSettings("agent-launch")}
          />
        </div>
    ) : (
      <StreamingChatWorkspace
        scopedSlots={retained}
        firstSend={firstSend}
        onSendNotice={(text) => surfaceCommands.execute("yomni.toast.show", { level: "error", text })}
        composerPreparation={retained ? undefined : composerPreparation}
        restoredSessionId={retained ? undefined : conversations.restoredSessionId}
        accountKey={accountKey}
        composerEdge={<PluginComposerEdgeSlot />}
        conversationPending={
          (!resolvedDestination && (routingBusy || routingFailed || projectBusy || conversationNavigationPending ||
            conversations.restoring)) || contextRestoring || !!presentation.pending
        }
        renderConversationTabs={renderTabs}
        presentation={{
          ...presentation,
          showSourceBadge: presentation.showSourceBadge ?? true,
          executor: presentation.executor ?? modeContext?.executor,
          defaultSelection: presentation.defaultSelection ?? modeContext?.defaultSelection,
          contextKey: customMode ? `mode:${modeId}:${modeContext?.key ?? ""}` : presentation.contextKey,
        }}
        projectName={currentProject?.name}
        projectMark={currentProject && <ProjectMark project={currentProject} />}
        resumeList={!customMode && !retained && !active && (
          <ResumeList title={t("conversation.resumeWork")} action={
            <Button type="button" variant="ghost" onClick={()=>window.dispatchEvent(new Event("yomni.open-command-palette"))}>
              {t("navigation.searchConversations")} <span aria-hidden="true">›</span>
            </Button>
          } items={conversations.items
            .filter(item => item.projectId === domainProjectId(projectId) && !item.hidden && !item.archived && !item.deletedAt && item.title)
            .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))
            .slice(0,3)
            .map(item => ({
              id: item.id,
              title: item.title,
              time: workspaceAge(item.updatedAt,i18n.language)?.label ?? "",
              open: () => void onOpenConversation(item),
            }))} />
        )}
        workbenchView={
          activeWorkbench?.conversationView?.placement === "workbench" ? activeWorkbench : undefined
        }
        workbenchBusy={
          !!activeWorkbench?.conversationView && conversations.items.some(
            (item) => item.projectId === domainProjectId(projectId) && runningSessions.has(item.id),
          )
        }
        onOpenConversation={async (id, messageId) => {
          if (!(await onOpenConversation(
            { id: id as import("@yomni/contracts").SessionId }, undefined, messageId,
            messageId ? projectId : undefined,
          ))) throw new Error("Couldn't open the conversation source");
        }}
        onOpenScheduledTask={(source) => {
          void openWorkbenchResource(source.projectId, {
            owner: source.owner,
            workbenchId: source.workbenchId,
            resource: source.taskId,
          }).then(
            (opened) => { if (!opened) setWorkbenchError(t("conversation.scheduledUnavailable")); },
            () => setWorkbenchError(t("conversation.scheduledUnavailable")),
          );
        }}
        onRefresh={conversations.refresh}
        onBranch={(id, sourceSelection, content, resumeEdited) =>
          conversations.fork(id, sourceSelection, content, resumeEdited)
        }
        onOpenBranchSource={async (origin) => {
          await onOpenConversation({ id: origin.sessionId }, undefined, origin.messageId, projectId);
        }}
        onNewConversation={
          activeWorkbench?.conversationView?.placement === "workbench" ? conversations.newDraft : newDraft
        }
        projectId={projectId}
        requestProjectForNewConversation={!customMode && !domainProjectId(projectId) ? requestProjectForComposer : undefined}
        onPrepareEnvironmentSession={customMode ? undefined : conversations.prepareEnvironmentSession}
        projectSelector={presentation.showProjectSelector === false ? undefined : projectSelector}
        sourceTarget={sourceTarget}
        attentionTarget={attentionTarget}
        streamStore={streamStore}
        conversation={
          presentation.pending && !liveContext && !rememberedModeContext &&
          modes.active?.item.content.conversationSource !== "project"
            ? null
            : sessionId ? active : null
        }
        draftGeneration={conversations.draftGeneration}
        selectionGeneration={generation}
        profiles={api.enabledProfiles}
        selection={selection}
        onSelection={setSelection}
        onStatusModelChange={(profile, remote) => updateStatusSelection(sessionId, profile, remote)}
        onSend={(content, model, attachments, contextMode, contextInput, binding, executionMode, hidden, workspace, turnExecutor, preparation) =>
          conversations.send(
            content, model, attachments, contextMode, contextInput, binding, executionMode, hidden,
            workspace, presentation.executor,
            turnExecutor, preparation,
          )
        }
        onOpenConnectors={(page) => {
          setSettingsPage(page ?? "");
          setSettings("connectors");
        }}
        onOpenSettings={() => { setSettingsPage(""); setSettings("models"); }}
      />
    );
    return retained ? scopeConversationPane(sessionId, pane) : pane;
  };
  const renderConversationContent = (
    presentation: NativeConversationPresentation<React.ReactNode> = {},
  ) => (
    <ApplicationPlatformProvider platform={platform}>
      <div className="content-slot">

        <WorkbenchPages
          scopeKey={pageScopeKey}
          pageKey={pageTarget.key}
          hidden={presentation.hidden}
          page={
            pageTarget.kind === "plugins" ? (
              <main
                className="plugins-workbench"
                aria-label={t("plugins.title")}
              >
                <PluginSettingsPage
                  key={`${projectId}:${conversations.active?.id ?? ""}:${workbenchResource ?? ""}`}
                  initialPluginId={workbenchResource}
                  projectId={projectId}
                  sessionId={conversations.active?.id}
                />
              </main>
            ) : pageTarget.kind === "connectors" ? (
              <ConnectorWorkbench
                projectId={projectId}
                sessionId={uiSessionId}
              />
            ) : pageTarget.kind === AUTOMATION_OVERVIEW_PAGE ? (
              <AutomationOverview
                key={pageScopeKey}
                projectId={overviewScope.projectId}
                projectSelector={projectSelector("inline")}
                conversationTitles={new Map(
                  conversations.items
                    .filter(
                      (item) =>
                        item.projectId === overviewScope.projectId &&
                        !item.deletedAt,
                    )
                    .map((item) => [item.id, item.title]),
                )}
                onOpenConversation={(id) =>
                  onOpenConversation(
                    { id: id as import("@yomni/contracts").SessionId },
                    undefined,
                    undefined,
                    overviewScope.workspaceId,
                  )
                }
                onManage={(entry) =>
                  openWorkbenchResource(entry.projectId, entry.manage, true)
                }
              />
            ) : pageTarget.kind === "settings" ? (
              renderSettings()
            ) : pageTarget.kind === "workbench" && activeWorkbench ? (
              <WorkbenchOutlet
                key={`${workbenchProjectId}:${activeWorkbench.id}`}
                id={activeWorkbench.id}
                projectId={workbenchProjectId}
                resource={workspaceResource}
              />
            ) : null
          }
          modal={
            settings !== null && settingsPresentation === "modal" ? (
              <Suspense fallback={null}>{renderSettings()}</Suspense>
            ) : null
          }
        >
          <PanelDock>
            <div className="workbench-chat">
              {usesProjectConversationPanes() && !presentation.contextKey && !presentation.pending && !presentation.hidden ? (
                <ConversationPanes
                  key={accountKey}
                  scope={JSON.stringify([projectId, conversations.draftGeneration])}
                  route={routedSessionId}
                  resolving={!!navigation?.resolving || navigation?.projectId !== domainProjectId(projectId)}
                  projects={projectItems}
                  view={conversations.view}
                  prefetch={prefetchOpenTab}
                  projectId={projectId}
                  accountKey={accountKey}
                  canRetain={(id) => conversations.items.some((item) =>
                    item.id === id && !item.deletedAt && item.projectId === domainProjectId(projectId)
                  )}
                  covered={pageTarget.kind !== "home"}
                  scopePane={scopeConversationPane}
                  recentIds={conversations.items.filter((item) =>
                    item.projectId === domainProjectId(projectId) && !item.deletedAt && !item.hidden && !item.archived
                  ).slice(0, 5).map((item) => item.id)}
                  render={(snapshot, retained) => renderConversationPane(snapshot, presentation, retained)}
                />
              ) : (
                <ConversationRegion
                  view={conversations.view}
                  render={(snapshot) => renderConversationPane(snapshot, presentation)}
                />
              )}
            </div>
          </PanelDock>
        </WorkbenchPages>

        {workbenchError && (
          <p className="run-error" role="alert">
            {workbenchError}
          </p>
        )}

        {(api.error || conversations.error) && (
          <p role="alert" className="app-error">
            {api.error || conversations.error}
            {!api.error && conversations.error && (
              <Button
                onClick={() => {
                  if (
                    conversationNavigationPending &&
                    navigation?.target.type === "conversation"
                  )
                    void conversations.select(
                      navigation.target
                        .sessionId as import("@yomni/contracts").SessionId,
                    );
                  else void conversations.retryRefresh();
                }}
              >
                {t("conversation.retryRefresh")}
              </Button>
            )}
          </p>
        )}
      </div>
    </ApplicationPlatformProvider>
  );
  const pluginUiActions = useMemo<Partial<PluginUiActions>>(
    () => ({
      observeRunEvents: runApi.onEvent,
      resolveWorkspace: conversationWorkspace,
      submitComposer: (projectId, sessionId) =>
        drafts.requestComposerSubmit(projectId, sessionId),
      resolveChildPanel: async (id, parentSessionId) => {
        const child = await services.conversations.getForDisplay(
          id as import("@yomni/contracts").SessionId,
        );
        if (
          !child ||
          child.deletedAt ||
          child.delegationSource?.parentSessionId !== parentSessionId
        )
          return;
        return {
          id: child.id,
          title: child.title.replace(/^(探索|审查|执行) Agent$/u, "$1智能体"),
        };
      },
      renderChildConversation: (id) => (
        <ChildConversationPanel sessionId={id} />
      ),
      renderError: (props) => <OperationErrorCard {...props} />,
      importSkill: async (path) => {
        const resolved = await services.skills.resolve({ source: path });
        if (!resolved.plans?.length)
          throw new Error(
            resolved.message ?? "Choose a folder containing a skill.",
          );
        for (const plan of resolved.plans)
          await services.skills.install(plan.id, { activation: "disabled" });
      },
    }),
    [services, drafts],
  );
  // Mode and sidebar subscribers can ask for the default layout several
  // times as selection changes. The panes already subscribe to their own
  // view. Keep their element (and render callback) stable for this render
  // of the workspace. A new workspace render captures fresh props as usual.
  const defaultConversation = nativeContent(renderConversationContent());
  const renderNativeConversation: PluginWorkspaceModeProps<React.ReactNode>["renderNativeConversation"] =
    (presentation) => presentation
      ? nativeContent(renderConversationContent(presentation))
      : defaultConversation;
  let statusView: ReturnType<typeof conversations.view.getSnapshot> | undefined;
  let statusModel: ReturnType<typeof statusSelections.get>;
  let statusSnapshot: StatusBarConversationScope;
  const getStatusScope = (): StatusBarConversationScope => {
    // Keep action targets aligned with the visible dock.
    const current = conversations.view.getDock();
    const sessionId = scopedUiSession(domainProjectId(projectId) ?? "", current.active);
    const model = statusSelections.get(statusScope(sessionId));
    if (current !== statusView || model !== statusModel) {
      statusView = current;
      statusModel = model;
      statusSnapshot = {
        sessionId: sessionId || undefined,
        profileId: model?.profileId ?? (sessionId ? undefined : selection.profileId),
        remoteWorkspace:
          model?.remoteWorkspace ??
          (current.active?.workspaceBinding?.path ?? newProject?.path)?.startsWith("ssh://"),
      };
    }
    return statusSnapshot;
  };
  const renderWorkspaceLayout = (
    content?: import("@yomni/contracts").WorkspaceModeLayout<React.ReactNode>,
    sections?: readonly WorkspaceSidebarSection[],
  ) =>
    renderLayout({
      statusBar: {
        projectId: domainProjectId(projectId),
        ...getStatusScope(),
        conversationScope: {
          subscribe: statusSelections.subscribe,
          getSnapshot: getStatusScope,
        },
        onOpenSettings: setSettings,
        onOpenConversation: (targetSessionId, targetProjectId) =>
          onOpenConversation(
            { id: targetSessionId as import("@yomni/contracts").SessionId },
            undefined,
            undefined,
            targetProjectId,
          ),
      },
      navigationMerged: sidebarVisible,
      navigationDocked: true,
      sidebarWidth: sidebarDragWidth ?? visibleSidebarWidth,
      className: `shell${sidebarCollapsed && sidebarDragWidth === null ? " sidebar-collapsed" : ""}${sidebarDragWidth !== null ? " sidebar-dragging" : ""}${activeWorkbench || pageSettings || builtinWorkbenchPage ? " workbench-mode" : ""}${pageSettings ? " settings-page-mode" : ""}`,
      navigation: (
        <>
          {rail && sidebarVisible && <ProjectRail
            addAction={projectSelector("rail")}
            items={projectItems.map(item=>({id:item.id,name:item.name,icon:<ProjectMark project={item} size={18} open={item.id === projectId} />}))} activeId={projectId} disabled={projectBusy}
            label={t("navigation.projectWork")} closeLabel={t("navigation.hideRail")}
            onClose={toggleRail} onSelect={id=>{
              const recent=conversations.items.find(item=>item.projectId===id&&!item.hidden&&!item.archived&&!item.deletedAt);
              if(recent) void onOpenConversation(recent,false,undefined,id);
              // Navigation must not reset the destination draft via the outgoing editor.
              else newProjectDraft(id, true);
            }}/>}
          {showActivityBar && (
            <ActivityBar
              leading={
                <Tooltip content={(i18n.language.startsWith("zh") ? "展开侧边栏" : "Expand sidebar") + " (" + shortcuts.sidebar + ")"} side="right">
                  <button type="button" aria-label={i18n.language.startsWith("zh") ? "展开侧边栏" : "Expand sidebar"} onClick={() => setSidebarCollapsed(false)}>
                    <PanelLeft size={16} />
                  </button>
                </Tooltip>
              }
              footer={
                <ConversationRegion view={conversations.view} background={retainProjectConversations()} render={({ active }) => (
                <SidebarFooter
                  openConversation={openFooterConversation}
                  expanded={false}
                  projectId={domainProjectId(projectId)}
                  sessionId={scopedUiSession(domainProjectId(projectId) ?? "", active)}
                  onSettings={setSettings}
                />
                )} />
              }
              hasUnread={unreadCount > 0}
              showNotifications={!sidebarVisible}
              items={workbenches}
              order={sidebarWorkbenchIds}
              entries={[
                {
                  id: AUTOMATION_OVERVIEW_PAGE,
                  title: t("automationOverview.title"),
                  icon: (
                    <Gauge
                      size={18}
                      selected={workbench === AUTOMATION_OVERVIEW_PAGE}
                    />
                  ),
                },
                ...(!sidebarVisible
                  ? [
                      {
                        id: "plugins",
                        title: t("plugins.title"),
                        icon: (
                          <Blocks
                            size={18}
                            selected={workbench === "plugins"}
                          />
                        ),
                      },
                    ]
                  : []),
                ...(!sidebarVisible
                  ? [
                      {
                        id: "connectors",
                        title: t("connectors.title"),
                        icon: (
                          <Plug
                            size={18}
                            selected={workbench === "connectors"}
                          />
                        ),
                      },
                    ]
                  : []),
              ]}
              notificationEntry={
                <NotificationEntry clientId={notificationClientId} />
              }
              active={settings ? "settings" : workbench}
              onNewConversation={() => {
                newProjectDraft();
                setSidebarCollapsed(false);
              }}
              onSettings={() => setSettings("general")}
              onWorkbench={openWorkbenchNavigation}
            />
          )}
        </>
      ),
      sidebar: (
        <Sidebar
          rail={rail} onToggleRail={toggleRail}
          workspaceContent={inSection ? undefined : content?.sidebar}
          sections={sections}
          modeControl={modeSwitcher}
          conversationView={conversations.view}
          notificationClientId={notificationClientId}
          showNotifications={sidebarVisible}
          navigation={renderNavigation("top")}
          bottomNavigation={renderNavigation("bottom")}
          footer={
            sidebarVisible ? (
              <div className="app-sidebar-navigation-footer">
                <ConversationRegion view={conversations.view} background={retainProjectConversations()} render={({ active }) => (
                <SidebarFooter
                  openConversation={openFooterConversation}
                  projectId={domainProjectId(projectId)}
                  sessionId={scopedUiSession(domainProjectId(projectId) ?? "", active)}
                  onSettings={setSettings}
                />
                )} />
              </div>
            ) : undefined
          }
          onAttention={(id) => {
            const item = conversations.items.find((item) => item.id === id);
            if (item) onOpenConversation(item, true);
          }}
          busy={projectBusy}
          onCollapse={() => setSidebarCollapsed(true)}
          resetKey={conversations.draftGeneration}
          projectLabels={Object.fromEntries(
            projectItems.map((item) => [item.id, item.name]),
          )}
          worktrees={sidebarWorktrees}
          detailed={detailedSidebar}
          onConversationStyle={setConversationStyle}
          projects={(statusIds, presentation) =>
            picker(
              (id, request) => (
                <ApplicationPlatformProvider platform={platform}>
                  <ConversationList
                    allItems={conversations.items}
                    detailed={detailedSidebar}
                    worktrees={sidebarWorktrees}
                    projectLabels={Object.fromEntries(
                      projectItems.map((item) => [item.id, item.name]),
                    )}
                    managementRequest={request}
                    onNew={id === "__merged_projects__" ? undefined : () => newProjectDraft(id)}
                    onAttention={(selectedId) => {
                      const item = conversations.items.find(
                        (item) => item.id === selectedId,
                      );
                      if (item) onOpenConversation(item, true);
                    }}
                    compact
                    initialLimit={5}
                    scopeKey={id}
                    scopeLabel={t("navigation.projectWork")}
                    items={conversations.items.filter(
                      (item) =>
                        (id === "__merged_projects__"
                          ? !!item.projectId
                          : item.projectId === domainProjectId(id)) &&
                        !item.hidden &&
                        !item.archived &&
                        !item.deletedAt,
                    )}
                    activeId={undefined}
                    conversationView={!inSection && settings === null ? conversations.view : undefined}
                    archived={false}
                    onArchiveView={() => {}}
                    onSelect={selectSidebarConversation}
                    onUpdate={conversations.update}
                    onDelete={conversations.remove}
                  />
                </ApplicationPlatformProvider>
              ),
              newProjectDraft,
              conversations.items,
              statusIds,
              presentation,
            )
          }
          items={conversations.items}
          settingsOpen={inSection || settings !== null || workbench !== "home"}
          archived={conversations.archived}
          onArchiveView={conversations.setArchived}
          onUpdate={conversations.update}
          onDelete={conversations.remove}
          newProjectLabel={
            content ? undefined : newProject ? newProject.name : undefined
          }
          onNew={() => newProjectDraft()}
          onSearch={() =>
            window.dispatchEvent(new Event("yomni.open-command-palette"))
          }
          onSelect={selectSidebarConversation}
          onSettings={() => setSettings("general")}
        />
      ),
      main: (
        <>
          {!sidebarCollapsed &&
            !activeWorkbench &&
            !pageSettings &&
            !builtinWorkbenchPage && (
              <div
                className="sidebar-resize-handle"
                role="separator"
                aria-label={t("navigation.resizeSidebar", {
                  defaultValue: "调整侧栏宽度",
                })}
                aria-orientation="vertical"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    event.preventDefault();
                    setSidebarWidth((value) => {
                      const next = leftSidebarWidth(
                        leftSidebarWidth(value, shellWidth) +
                          (event.key === "ArrowLeft" ? -16 : 16),
                        shellWidth,
                      );
                      localStorage.setItem("yomni.sidebar.width", String(next));
                      return next;
                    });
                  }
                }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  const start = event.clientX;
                  const width = visibleSidebarWidth;
                  const pointerId = event.pointerId;
                  let requested = width;
                  const move = (next: PointerEvent) => {
                    if (next.pointerId !== pointerId) return;
                    requested = width + next.clientX - start;
                    setSidebarDragWidth(
                      leftSidebarDragWidth(requested, shellWidth),
                    );
                  };
                  const end = (next: Event) => {
                    if (
                      next instanceof PointerEvent &&
                      next.pointerId !== pointerId
                    )
                      return;
                    if (next.type === "pointerup") {
                      setSidebarCollapsed(
                        requested <= LEFT_SIDEBAR_MIN_WIDTH / 2,
                      );
                      if (requested > LEFT_SIDEBAR_MIN_WIDTH / 2)
                        setSidebarWidth(
                          leftSidebarWidth(requested, shellWidth),
                        );
                    }
                    setSidebarDragWidth(null);
                    window.removeEventListener("pointermove", move);
                    window.removeEventListener("pointerup", end);
                    window.removeEventListener("pointercancel", end);
                    window.removeEventListener("blur", end);
                  };
                  window.addEventListener("pointermove", move);
                  window.addEventListener("pointerup", end);
                  window.addEventListener("pointercancel", end);
                  window.addEventListener("blur", end);
                }}
              />
            )}
          <ConversationRegion view={conversations.view} background={retainProjectConversations()} render={({ active }) => (
          <HostInjections
            projectId={projectId}
            sessionId={
              !pageSettings && workbench === "home"
                ? (active?.id ?? "")
                : ""
            }
          />
          )} />
          {content ? content.main : renderNativeConversation()}
        </>
      ),
    });
  const defaultLayout = nativeContent(
    <ApplicationPlatformProvider platform={platform}>
      {renderWorkspaceLayout()}
    </ApplicationPlatformProvider>,
  );
  const renderSharedLayout = (
    content?: import("@yomni/contracts").WorkspaceModeLayout<React.ReactNode>,
    sections?: readonly WorkspaceSidebarSection[],
  ) => {
    if (content === undefined && !sections?.length) return defaultLayout;
    return nativeContent(
      <ApplicationPlatformProvider platform={platform}>
        {renderWorkspaceLayout(content, sections)}
      </ApplicationPlatformProvider>,
    );
  };
  const navigationTarget = navigation?.target;
  return (
    <ConversationActivityProvider>
      <ConversationRegion view={conversations.view} background={retainProjectConversations()} render={({ active }, children) => (
      <PluginUiProvider
        accountKey={accountKey}
        projectId={projectId}
        resolveProjectId={domainProjectId}
        sessionId={scopedUiSession(domainProjectId(projectId) ?? "", active)}
        discoverTools={!retainProjectConversations() || !!active && runningSessions.has(active.id)}
        actions={pluginUiActions}
        openConversation={openScopedConversation}
      >{children}</PluginUiProvider>
      )}>
        {projectChoice && projectSelector("dialog", {
          close: () => setProjectChoice(undefined),
          select: async (id) => {
            if (!(await projectChoice.select(id))) return false;
            setProjectChoice((current) => current === projectChoice ? undefined : current);
            return true;
          },
        })}
        <ConversationRegion view={conversations.view} background={retainProjectConversations()} render={({ active }) => {
          const sessionId = scopedUiSession(domainProjectId(projectId) ?? "", active);
          return (
        <ApplicationContribution
          slot="yomni.app-conversations.notification-presenter"
          context={{
            ...(domainProjectId(projectId)
              ? { projectId: domainProjectId(projectId) }
              : {}),
            ...(sessionId ? { sessionId } : {}),
          }}
          ownerProps={{
            clientId: notificationClientId,
            projectId: domainProjectId(projectId),
            sessionId:
              settings === null && !activeWorkbench && !builtinWorkbenchPage
                ? active?.id
                : undefined,
            onNavigate: onNotificationNavigate,
          }}
        />
          );
        }} />
        <ConversationRegion view={conversations.view} background={retainProjectConversations() && "dock"} render={({ active, generation }, children) => (
        <PanelProvider
          conversationTitle={(id) => {
            const project = domainProjectId(projectId);
            if (!project) return;
            const item = conversations.items.find(row => row.id === id && row.projectId === project);
            return item && !item.deletedAt && !item.archived && !item.hidden ? item.title : undefined;
          }}
          sessionId={scopedUiSession(domainProjectId(projectId) ?? "", active)}
          accountKey={accountKey}
          mainPanelsEnabled={showConversationTabs}
          mainPanelResetKey={JSON.stringify([
            navigation?.key,
            generation,
            conversations.draftGeneration,
          ])}
          navigateToPanelOrigin={({ projectId, sessionId }) =>
            sessionId
              ? onOpenConversation({
                  id: sessionId as import("@yomni/contracts").SessionId,
                })
              : newDraft(projectId, true)
          }
          adoptedDraftSessionId={conversations.adoptedDraftSessionId}
          ensureSession={async () => {
            if (!customMode && !domainProjectId(projectId) && !conversations.view.getSnapshot().active) {
              requestProjectForComposer();
              return;
            }
            await conversations.ensureSession();
          }}
          shellWidth={shellWidth}
          sidebarVisible={sidebarVisible}
          beforeCloseLocal={sideConversationClose.beforeClose}
          renderLocal={(tab, active) => tab.id === sideConversationPanelId && tab.resource ? (
            <SideConversationPanel tab={tab} active={active} accountKey={accountKey}
              profiles={api.enabledProfiles} selection={selection} onOpenSettings={() => setSettings("models")} />
          ) : null}
        >{children}</PanelProvider>
        )}>
          <ApplicationPlatformProvider platform={platform}>
        <ConversationRegion view={conversations.view} background={retainProjectConversations()} render={({ active }) => (
        <CommandPalette
          projectIds={[...projectItems.map((item) => item.id), "independent"]}
          projectLabels={Object.fromEntries(
            projectItems.map((item) => [item.id, item.name]),
          )}
          onConversation={(item) =>
            void onOpenConversation(item, undefined, item.matchedMessageId)
          }
          projectId={projectId}
          sessionId={active?.id ?? ""}
          workbenches={workbenches}
          onWorkbench={(id) => {
            setWorkbenchResource(undefined);
            openWorkbenchNavigation(id);
          }}
          commands={[
            {
              id: "builtin.new",
              title: t("conversation.new"),
              category: t("navigation.conversations"),
              keywords: ["new", "chat", "新建"],
              kind: "action",
              run: () => newProjectDraft(),
            },
            {
              id: "builtin.settings",
              title: t("navigation.settings"),
              category: t("navigation.settings"),
              keywords: ["settings", "preferences", "设置"],
              kind: "navigation",
              run: () => setSettings("general"),
            },
            {
              id: "builtin.plugins",
              title: t("plugins.title"),
              category: t("navigation.settings"),
              keywords: ["plugins", "extensions", "插件"],
              kind: "navigation",
              run: () => {
                setWorkbenchResource(undefined);
                setWorkbench("plugins");
                setSettings(null);
              },
            },
            {
              id: "builtin.connectors",
              title: i18n.language.startsWith("zh") ? "连接器" : "Connectors",
              category: t("navigation.conversations"),
              keywords: ["connectors", "mcp", "连接器"],
              kind: "navigation",
              run: () => openWorkbenchNavigation("connectors"),
            },
            {
              id: "builtin.automation-overview",
              title: t("automationOverview.title"),
              category: t("navigation.conversations"),
              keywords: [
                "automation",
                "schedule",
                "workflow",
                "自动化",
                "定时任务",
                "工作流",
              ],
              kind: "navigation",
              run: () => openWorkbenchNavigation(AUTOMATION_OVERVIEW_PAGE),
            },
            {
              id: "builtin.home",
              title: i18n.language.startsWith("zh")
                ? "返回对话"
                : "Go to conversations",
              category: t("navigation.conversations"),
              keywords: ["home", "conversation", "对话"],
              kind: "navigation",
              run: () => {
                setWorkbench("home");
                setSettings(null);
              },
            },
            {
              id: "builtin.sidebar",
              title: i18n.language.startsWith("zh")
                ? "切换侧边栏"
                : "Toggle sidebar",
              category: i18n.language.startsWith("zh") ? "视图" : "View",
              keywords: ["sidebar", "toggle", "侧边栏"],
              kind: "action",
              run: () => setSidebarCollapsed((value) => !value),
            },
            ...projectItems.map((item) => ({
              id: `builtin.project.${item.id}`,
              title: i18n.language.startsWith("zh")
                ? `打开项目：${item.name}`
                : `Open project: ${item.name}`,
              category: i18n.language.startsWith("zh") ? "项目" : "Projects",
              keywords: [item.name, item.path, "project", "项目"],
              kind: "navigation" as const,
              run: () => {
                onScopeChange(item.id);
                setWorkbench("home");
                setSettings(null);
              },
            })),
          ]}
        />
        )} />
          </ApplicationPlatformProvider>
          <ConversationRegion view={conversations.view} render={({ active }) => (
          <ConversationReadTracking
            sessionId={
              !settings && !activeWorkbench && !builtinWorkbenchPage
                ? active?.id
                : undefined
            }
          />
          )} />
          {sideConversationClose.dialog}
          {navigation && navigationTarget && navigationTarget.type !== "settings" && (
            <ConversationRegion view={conversations.view} render={({ active }) =>
              active?.id === navigationTarget.sessionId &&
              !navigation.signal?.aborted && (
                <ConversationSourceSurface
                  request={navigation.key}
                  surface={navigation.route?.surface}
                />
              )} />
          )}
          <div
            ref={shellRef}
            className="workspace-mode-viewport"
            data-workspace-sidebar-collapsed={
              sidebarCollapsed && sidebarDragWidth === null
            }
            style={
              {
                "--yomni-chat-sidebar-width": `${sidebarDragWidth ?? visibleSidebarWidth}px`,
              } as React.CSSProperties
            }
          >
            <ConversationRegion view={conversations.view} background={retainProjectConversations()} render={({ active }) => (
              <WorkspaceModeRenderer
                entry={modes.active}
                entries={modes.entries}
                renderSharedLayout={renderSharedLayout}
                props={modeProps(active)}
                sectionProps={(entry, selected) => {
                  const base = modeProps(selected ? active : null);
                  const api = selected ? base.api : inactiveApis.get(entry.item.handle)!;
                  return {
                    ...base,
                    api,
                    snapshot: selected ? base.snapshot : {
                      accountKey: workspaceAccount, locale: i18n.language,
                      view: "conversation", models: publicProfiles, selection,
                    },
                    section: {
                      active: selected,
                      activate: () => {
                        if (api.signal.aborted) return;
                        onCancelNavigation();
                        setSettings(null);
                        setWorkbench("home");
                        setSourceTarget(undefined);
                        setAttentionTarget(undefined);
                        if (!selected) onModeChange(entry.item.id);
                      },
                    },
                    renderNativeConversation: selected ? renderNativeConversation : () => null,
                  };
                }}
              />
            )} />
          </div>
        </ConversationRegion>
      </ConversationRegion>
    </ConversationActivityProvider>
  );
}

export default ApplicationWorkspace;
