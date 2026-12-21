import { composerShortcutKey, useInputPreferences } from "@yomni/ui-runtime/preference-storage";
import { composerInlineToken, visibleComposerText } from "@yomni/plugin-sdk/composer-ui";
import { connectorTarget } from "./connector-actions";
import { scopedComposer as scopedComposerForPlatform } from "@yomni/plugin-sdk/application-clients";
import { AGENT_SESSION_HISTORY_DRAG_TYPE, AGENT_SESSION_HISTORY_PANEL } from "@yomni/contracts/model-cli";
import { reportOperationError } from "../errors/operation-error-events";
import { conversationLink } from "@yomni/contracts/application-ui";
import { TranscriptReveal } from "./transcript-reveal";
import { MessageLinkContext } from "./message-link-context";
import { retractEarlySend } from "./retract-early-send";
import type { ComposerDraft } from "@yomni/plugin-sdk/composer-ui";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";
import type { ScheduleChatMessageInput } from "@yomni/contracts";
import { domainUiRequest } from "../../app/project-scope";
import { conversationWorkspace } from "../../app/conversation-workspace";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { domainProjectId } from "../../app/project-scope";
import { recordWorkbenchTiming } from "../../app/timing";
import {
  launchedAgentApprovalMode,
  resumableRun,
  runInterruption,
  type ConversationWorkflowSnapshot as Conversation,
} from "@yomni/contracts/conversation-workflow";
import { applicationPlatform } from "@yomni/plugin-sdk/application";
import { conversationAgentIdentity } from "./agent-identity";
import { ConversationWelcome } from "./ConversationWelcome";
import { ConversationBackgroundMenu } from "./ConversationBackgroundMenu";
import { ConversationSourceBadges } from "./ConversationSourceBadges";
import { useStableEvent } from "./useStableEvent";
import {
  conversationModel,
  conversationModelKey,
  conversationModelLocked,
  saveConversationModel,
  supportsConversationExecutor,
} from "./conversation-model";
import {
  ComposerEnvironment,
  ComposerSessionEnvironment,
} from "@yomni/ui-runtime";
import {
  createContext,
  memo,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
} from "react";
import { AppMark } from "../../app/AppMark";
import { runApi } from "../../app/run-api";
import { beginContinuation, RefusedStart, UnconfirmedStart } from "./run-start-receipt";
import { SendPreparation, UnsentMessage } from "./send-preparation";
import { WorkModePicker } from "@yomni/ui/agent-tool-results";
import { conversationApi } from "../../app/conversation-api";
import { resolveContextReferences } from "./resolve-context-references";
import { stageWorkbenchDraft } from "./stage-workbench-draft";
import { followupNeedsDraft } from "./followup-reference-scope";
import { workbenchContextReferences } from "./workbench-context-references";
import { syncWorkbenchDraftReferences } from "./sync-workbench-draft-references";
import { nativeDetailTurn } from "./native-detail-turn";
import { modelRunError } from "./model-run-error";
import { MessageChangeError } from "./message-deletion-error";
import {
  alignConversationEnd,
  conversationReadingPosition,
  isConversationEndScroll,
  rememberConversationReadingPosition,
  restoreConversationReadingPosition,
} from "./conversation-reading-position";
import { revealConversationSource } from "./conversation-source-target";
import { conversationSourceOutputCallId } from "./conversation-find-documents";
import {
  ConversationFindBar,
  type ConversationFindTarget,
} from "./ConversationFindBar";
import { ConversationQuestionSearch } from "./ConversationQuestionSearch";
import { ConversationTerminalOutputContext, ConversationTerminalOutputStore } from "./terminal-find-output";
import { ToolApprovalScope } from "./ToolApprovalScope";
import { CapsuleButton, CapsuleGroup } from "@yomni/ui/capsule-toolbar";
import { Button } from "@yomni/ui/primitives";
import {
  ActionBarLayoutProvider,
  ChatComposerDock,
  ChatMessageList,
  ChatTopbar,
  ChatToolbarButton,
} from "@yomni/ui/chat";
import { MessageScroller } from "@yomni/ui/message-scroller";
import { RetainedTranscript } from "./RetainedTranscript";
import { useConversationPaneActive, useConversationPaneVisible } from "./ConversationPanes";
import { groupTurns } from "./processProjection";
import { Tooltip } from "@yomni/ui/tooltip";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type {
  NativeConversationPresentation,
  ChatMessage,
  ModelProfile,
  ModelSelection,
} from "@yomni/contracts";
import { localizeMetadata, runSaveIssue, unwrapHostResult } from "@yomni/contracts";
import { modelEfforts, resolveCliModelVariant } from "@yomni/model-catalog";
import {
  ChatComposer,
  useChatComposer,
  type ComposerPreparation,
} from "./ChatComposer";
import { WorkbenchExecutionSettings } from "./WorkbenchExecutionSettings";
import { WorkbenchSessionPicker } from "./WorkbenchSessionPicker";
import { useWorkbenchDetailLayout } from "./useWorkbenchDetailLayout";
import { detailWidthKey } from "./workbench-detail-layout";
import {
  readWorkbenchModel,
  workbenchModelKey,
  writeWorkbenchModel,
} from "./workbench-model";
import { QueuedInputs } from "./QueuedInputs";
import { modelAvailable } from "./model-availability";
import { conversationMetrics } from "./conversationMetrics";
import { RunStatistics } from "./RunStatistics";
import { emptyStream, type StreamState } from "./useRunStreams";
import {
  ToolApprovals,
  ConversationMessages,
  ConversationStage,
  ToolTimeline,
} from "./deferred-chat-content";
import { MessageBookmarkList } from "./MessageBookmarkList";
import { SideConversationMenu, SideChatSelection, useSideChatLauncher } from "./SideConversationActions";
import {
  Folder,
  MessagesSquare,
  Sparkles,
  Clock,
  GitBranch,
  FileText,
  Search,
  Plus,
  X,
  Target,
} from "@yomni/ui/icons";
import { GoalElapsed } from "./GoalElapsed";
import { usePanels } from "@yomni/ui-runtime";
import { MainPanelContent, PanelLayoutControls } from "@yomni/ui-runtime";
import { PanelDockAction } from "@yomni/ui/panel-dock";
import { PanelRightClose } from "@yomni/ui/icons";
import { PluginOverlaySlot } from "@yomni/ui-runtime";
import { PluginHeaderSlot } from "@yomni/ui-runtime";
import { usePluginUi, useUiSlotDirectory, useMountedUiSlot } from "@yomni/ui-runtime";
import { MessageFollowUp } from "@yomni/ui-runtime";
import { HostPanelRenderer } from "@yomni/ui-runtime";
import { conversationViewState } from "./conversation-view-state";
import {
  conversationActor,
  displayMessageContent,
} from "@yomni/plugin-sdk/conversation-content";
import {
  composerDraftKey,
  composerNodeDraftKey,
  composerScopedDraftKey,
  composerSkillMarker,
  useComposerDrafts,
  useComposerDraft,
} from "@yomni/plugin-sdk/composer-ui";

interface PendingMessage {
  sessionId: string | undefined;
  previousUserId: string | undefined;
  message: ChatMessage;
}

interface SentDraft {
  project: string;
  scope: string;
  generation: number;
  originSessionId: string | undefined;
  original: ComposerDraft;
  visible: boolean;
  requested: boolean;
  preparation?: SendPreparation;
  receipt?: { sessionId: string; runId: string };
}

/** A blank tab is replaced by a session-keyed pane when its first send starts. */
export interface FirstSendHandoff {
  current: SentDraft | undefined;
  activeSession(): string | undefined;
}

interface Props {
  scopedSlots?: boolean;
  readonly firstSend?: FirstSendHandoff | undefined;
  readonly composerPreparation?: React.Ref<ComposerPreparation> | undefined;
  readonly restoredSessionId?: string | undefined;
  readonly sidePanel?: { readonly active: boolean };
  readonly presentation?:
    | NativeConversationPresentation<React.ReactNode>
    | undefined;
  readonly accountKey?: string;
  readonly composerEdge?: React.ReactNode;
  readonly conversationPending?: boolean | undefined;
  readonly projectName?: string | undefined;
  readonly projectMark?: React.ReactNode;
  readonly resumeList?: React.ReactNode;
  readonly attentionTarget?: { sessionId: string; key: number } | undefined;
  readonly workbenchView?:
    | import("@yomni/contracts").PluginUiDescriptor
    | undefined;
  readonly workbenchBusy?: boolean;
  readonly onOpenConversation: (
    id: import("@yomni/contracts").SessionId,
    messageId?: string,
  ) => Promise<void>;
  readonly onOpenScheduledTask: (
    source: NonNullable<Conversation["scheduledSource"]>,
  ) => void;
  readonly onOpenBranchSource: (
    source: NonNullable<Conversation["branchedFrom"]>,
  ) => Promise<void>;
  readonly onBranch: (
    messageId: string,
    selection: ModelSelection,
    editContent?: string,
    resumeEdited?: boolean,
  ) => Promise<import("@yomni/contracts").SessionId | undefined>;
  readonly onRefresh: () => Promise<void>;
  readonly onNewConversation: () => void;
  readonly renderConversationTabs?: (
    submissionPending: boolean,
    selection: ModelSelection,
    canHandoff: boolean,
    surfaceActionTarget: HTMLElement | null,
  ) => React.ReactNode;
  readonly projectId: string;
  readonly requestProjectForNewConversation?: ((draft: ComposerDraft) => void) | undefined;
  readonly onPrepareEnvironmentSession?:
    | ((adopt?: boolean) => Promise<string | undefined>)
    | undefined;
  readonly projectSelector?:
    | ((variant: "inline" | "composer") => React.ReactNode)
    | undefined;
  readonly sourceTarget?:
    | {
        sessionId: string;
        messageId: string;
        matchText?: string | undefined;
        key: number;
      }
    | undefined;
  readonly streams: Record<string, StreamState>;
  readonly selection: ModelSelection;
  readonly onSelection: (value: ModelSelection) => void;
  readonly onStatusModelChange?: (profileId: string, remoteWorkspace: boolean | undefined) => void;
  readonly draftGeneration: number;
  readonly selectionGeneration?: number;
  readonly onSendNotice?: (text: string) => Promise<unknown>;
  readonly onSend: (
    content: string,
    selection: ModelSelection,
    attachmentIds?: readonly string[],
    contextMode?: import("@yomni/contracts").StartRunInput["contextMode"],
    contextInput?: string,
    draftBinding?: import("@yomni/contracts").NativeComposerDraftBinding,
    executionMode?: import("@yomni/contracts").StartRunInput["executionMode"],
    hidden?: boolean,
    workspace?: {
      path?: string | undefined;
      guard?: "ask" | "allow" | undefined;
    },
    turnExecutor?: import("@yomni/contracts").ConversationExecutorRef,
    preparation?: SendPreparation,
  ) => Promise<{ sessionId: string; runId: string }>;
  readonly conversation: Conversation | null;
  readonly profiles: readonly ModelProfile[];
  readonly onOpenConnectors?: (page?: string) => void;
  readonly onOpenSettings: () => void;
}

function useConversationPanels() {
  const panels = usePanels();
  const open = useStableEvent(panels.open);
  const close = useStableEvent(panels.close);
  const toggle = useStableEvent(panels.toggle);
  const returnMainPanel = useStableEvent(panels.returnMainPanel);
  const { activeMainPanel, visible, stageTargets } = panels;
  const activeTab = activeMainPanel
    ? panels.mainPanels.find(({ id }) => id === activeMainPanel)?.tab
    : undefined;
  const stages = panels.tabs.some(tab => tab.stageId) ? panels.tabs : undefined;
  const rightVisible = panels.layout.visible.right;
  return useMemo(() => ({
    open, close, toggle, returnMainPanel, activeMainPanel, activeTab, stages,
    stageTargets, rightVisible, visible,
  }), [
    open, close, toggle, returnMainPanel, activeMainPanel, activeTab, stages,
    stageTargets, rightVisible, visible,
  ]);
}

const PaneSlots = createContext<{
  workbenchItems: ReturnType<typeof useMountedUiSlot>;
  stageItems: ReturnType<typeof useMountedUiSlot>;
} | null>(null);

// Start the session's structural slots with its authorized pane, alongside
// the display read. Keep the same mounts as the waiting child becomes a chat.
export function ConversationSlots({ children }: { children: React.ReactNode }) {
  const workbenchItems = useMountedUiSlot("yomni.app-conversations.workbenches");
  const stageItems = useMountedUiSlot("yomni.app-conversations.stage");
  const value = useMemo(() => ({ workbenchItems, stageItems }), [workbenchItems, stageItems]);
  return <PaneSlots.Provider value={value}>{children}</PaneSlots.Provider>;
}

// Re-selecting a parked transcript can restore a completely different dock
// without changing the main editor, its stage, or its layout controls.
export function ChatWorkspace(props: Props) {
  const panels = useConversationPanels();
  const content = <WorkspaceContent {...props} panels={panels} />;
  return props.scopedSlots ? content : <ConversationSlots>{content}</ConversationSlots>;
}

const WorkspaceContent = memo(function WorkspaceContent({
  panels,
  firstSend,
  composerPreparation,
  restoredSessionId,
  sidePanel,
  accountKey = "",
  composerEdge,
  presentation = {},
  conversationPending = false,
  projectName,
  projectMark,
  resumeList,
  workbenchView,
  workbenchBusy = false,
  onOpenConversation,
  onOpenScheduledTask,
  onOpenBranchSource,
  onBranch,
  onRefresh,
  onNewConversation,
  renderConversationTabs,
  projectId,
  requestProjectForNewConversation,
  onPrepareEnvironmentSession,
  projectSelector,
  sourceTarget,
  attentionTarget,
  streams,
  selection: selectedModel,
  onSelection,
  onStatusModelChange,
  draftGeneration,
  selectionGeneration = 0,
  onSend,
  onSendNotice,
  conversation,
  profiles,
  onOpenConnectors,
  onOpenSettings,
}: Props & { panels: ReturnType<typeof useConversationPanels> }): React.JSX.Element {
  const paneVisible = useConversationPaneVisible();
  const { t, i18n } = useTranslation("core");
  const services = useApplicationServices();
  const platform = useApplicationPlatform();
  // Reuse this scope when the restored conversation becomes visible.
  const restoredComposer = useChatComposer(
    projectId,
    restoredSessionId,
    accountKey,
    Boolean(restoredSessionId),
  );
  const scopedComposer = (projectId?: string, sessionId?: string) =>
    scopedComposerForPlatform(projectId, sessionId, platform);

  const drafts = useComposerDrafts(accountKey);
  const {
    readComposerDraft,
    updateComposerDraft,
    reconcileUnsentComposerDrafts,
    claimComposerDraftStart,
    composerDraftStartBlocked,
    readComposerDraftReceipt,
    recordComposerDraftReceipt,
    registerComposerSubmit,
  } = drafts;
  const lastUserMessage = useMemo(
    () => conversation?.messages.findLast((message) => message.role === "user"),
    [conversation?.messages],
  );
  const [executionMode, setExecutionMode] =
    useState<
      NonNullable<import("@yomni/contracts").StartRunInput["executionMode"]>
    >("default");
  useEffect(() => {
    setExecutionMode(
      lastUserMessage?.executionMode === "goal"
        ? "goal"
        : "default",
    );
  }, [conversation?.id]);
  const mainPanel = !sidePanel && renderConversationTabs ? panels.activeMainPanel : "";
  const activeMainPanel = useConversationPaneActive(!!mainPanel) ? mainPanel : "";
  const activeMainTab = activeMainPanel ? panels.activeTab : undefined;
  // The tab strip can render its portal on the first pass. Attaching its
  // destination must not cause the whole transcript to render again.
  const [surfaceActionTarget] = useState(() => {
    const target = document.createElement("span");
    target.className = "conversation-surface-slot";
    return target;
  });
  const attachSurfaceAction = useCallback((node: HTMLSpanElement | null) => {
    if (node) node.append(surfaceActionTarget);
    else surfaceActionTarget.remove();
  }, [surfaceActionTarget]);
  const [paneActionTarget, setPaneActionTarget] = useState<HTMLDivElement | null>(null);
  const stream = streams[conversation?.id ?? ""] ?? emptyStream;
  const running = Boolean(stream.runId);
  // A static transcript has its own tool renderers. Updating the directory
  // must not rebuild the entire editor and transcript when neither consumer
  // below is using it.
  const { tools, revisions, open: openPluginUi } = usePluginUi({
    select: "tools",
    observeRevisions: !!workbenchView,
    observeTools: running || (!!sourceTarget && sourceTarget.sessionId === conversation?.id),
  });
  const { workbenchItems, stageItems } = useContext(PaneSlots)!;
  const headerItems = useUiSlotDirectory("yomni.app-conversations.header", {
    active: !!conversation?.scheduledSource,
  });
  const stageDescriptor = sidePanel ? undefined : stageItems.find((item) => item.stage);
  const panelItems = useUiSlotDirectory("yomni.app-conversations.panels", {
    active: !!conversation?.scheduledSource?.presentation?.panel || !!stageDescriptor,
  });
  const [workbenchHasContent, setWorkbenchHasContent] = useState(false);
  const workbenchWorkspace = useRef<string | undefined>(undefined);
  const [workbenchBinding, setWorkbenchBinding] = useState<{
    projectId: string;
    contributionId: string;
    workspaceKey: string;
  }>();
  const [activeComposerDraft, setActiveComposerDraft] =
    useState<import("@yomni/contracts").NativeComposerDraftBinding>();
  const activeComposerDraftRef = useRef(activeComposerDraft);
  activeComposerDraftRef.current = activeComposerDraft;
  const [draftComposerHost, setDraftComposerHost] = useState<{
    surfaceId: string;
    draftId: string;
    revision: number;
    element: HTMLElement;
  }>();
  const startedComposerDrafts = useRef(new Set<string>());
  const [, refreshWorkbenchModel] = useState(0);
  const [workbenchModelFailure, setWorkbenchModelFailure] = useState("");
  const modelKey =
    workbenchView &&
    workbenchBinding?.projectId === projectId &&
    workbenchBinding.contributionId === workbenchView.id
      ? workbenchModelKey(
          projectId,
          workbenchView.id,
          workbenchBinding.workspaceKey,
        )
      : undefined;
  const workbenchModel = modelKey ? readWorkbenchModel(modelKey) : undefined;
  useEffect(() => setWorkbenchModelFailure(""), [modelKey]);
  const executionDraftKey =
    activeComposerDraft &&
    activeComposerDraft.projectId === projectId &&
    activeComposerDraft.workbenchId === workbenchView?.id &&
    activeComposerDraft.workspaceKey === workbenchBinding?.workspaceKey
      ? composerScopedDraftKey(projectId, undefined, {
          contributionId: activeComposerDraft.workbenchId,
          workspaceKey: activeComposerDraft.workspaceKey,
          draftId: activeComposerDraft.draftId,
        })
      : undefined;
  const draftExecution = executionDraftKey
    ? readComposerDraft(executionDraftKey).execution
    : undefined;
  const savedSessionModel = conversationModel(
    conversation,
    presentation.defaultSelection ?? selectedModel,
  );
  useEffect(() => {
    if (!conversation || !savedSessionModel.profileId || !savedSessionModel.model) return;
    try {
      // The model picker may have filled in CLI defaults in a child effect.
      // Only seed a missing selection, never overwrite that newer choice.
      if (!readWorkbenchModel(conversationModelKey(conversation.projectId, conversation.id)))
        saveConversationModel(conversation, savedSessionModel);
    } catch (cause) {
      setError(String(cause));
    }
  }, [conversation?.id, savedSessionModel]);
  const listedSelection = (value: ModelSelection) =>
    resolveCliModelVariant(profiles.find((item) => item.id === value.profileId), value);
  const sessionModel = listedSelection(savedSessionModel);
  const nextModel = listedSelection(
    draftExecution?.selection ??
    (conversation ? sessionModel : workbenchModel) ??
    presentation.defaultSelection ??
    selectedModel,
  );
  const sideParent = !sidePanel && !conversationPending && conversation?.recordRevision !== undefined && !conversation.archived && !conversation.sideConversation
    ? conversation
    : null;
  const sideChat = useSideChatLauncher(sideParent, nextModel);
  useLayoutEffect(() => {
    if (!executionDraftKey || readComposerDraft(executionDraftKey).execution)
      return;
    if (
      updateComposerDraft(executionDraftKey, {
        execution: { selection: workbenchModel ?? selectedModel },
      })
    )
      refreshWorkbenchModel((value) => value + 1);
  }, [executionDraftKey, workbenchModel, selectedModel]);
  const [workspaceLocation, setWorkspaceLocation] =
    useState<import("@yomni/contracts").ConversationWorkspace>();
  const [workspaceFailure, setWorkspaceFailure] = useState("");
  const workspaceSessionId = activeComposerDraft ? undefined : conversation?.id;
  const reportHistoryResumeError = useStableEvent((cause: unknown) => {
    reportOperationError(cause, domainProjectId(projectId));
  });
  useEffect(() => {
    if (!workbenchView) return;
    let alive = true;
    setWorkspaceFailure("");
    void conversationWorkspace(projectId, workspaceSessionId)
      .then((result) => {
        if (!alive) return;
        setWorkspaceLocation(result);
      })
      .catch((cause) => {
        if (alive) {
          setWorkspaceLocation(undefined);
          setWorkspaceFailure(String(cause));
        }
      });
    return () => {
      alive = false;
    };
  }, [
    workbenchView?.id,
    projectId,
    workspaceSessionId,
    conversation?.scheduledSource?.workspace?.path,
  ]);
  const visibleWorkspace =
    workspaceLocation &&
    workspaceLocation.projectId === domainProjectId(projectId) &&
    workspaceLocation.sessionId === workspaceSessionId
      ? workspaceLocation
      : undefined;
  const changeSelection = (value: ModelSelection) => {
    const nextProfile = profiles.find(
      (profile) => profile.id === value.profileId,
    );
    if (
      nextProfile?.connection?.kind === "agent" &&
      nextProfile.connection.adapterId !== "codex"
    )
      setExecutionMode("default");
    if (conversation && !activeComposerDraft) {
      try {
        saveConversationModel(conversation, value);
        refreshWorkbenchModel((current) => current + 1);
      } catch (cause) {
        setError(String(cause));
      }
      return;
    }
    if (!workbenchView) {
      onSelection(value);
      return;
    }
    if (!modelKey) return;
    try {
      if (executionDraftKey) {
        if (
          !updateComposerDraft(executionDraftKey, {
            execution: {
              selection: value,
            },
          })
        )
          throw new Error("Draft configuration unavailable");
      } else writeWorkbenchModel(modelKey, value);
      setWorkbenchModelFailure("");
      refreshWorkbenchModel((value) => value + 1);
    } catch (cause) {
      setWorkbenchModelFailure(String(cause));
      setError(String(cause));
    }
  };
  const followupContexts = useRef<
    NonNullable<
      NonNullable<
        import("@yomni/contracts").PluginUiView["conversationView"]
      >["followupContexts"]
    >
  >([]);
  const [visibleFollowupContexts, setVisibleFollowupContexts] = useState(
    followupContexts.current,
  );
  const [contextPreview, setContextPreview] = useState<{
    key: string;
    text: string;
    error: string;
    loading: boolean;
  }>();
  const [contextPreviewOpen, setContextPreviewOpen] = useState(false);
  const importingMaterials = useRef(false);
  const [materialImporting, setMaterialImporting] = useState(false);
  useEffect(() => {
    if (!workbenchView) return;
    let alive = true;
    void applicationPlatform()
      .ui.uiRequest(
        domainUiRequest({
          id: workbenchView.id,
          projectId,
          sessionId: conversation?.id ?? "",
          locale: i18n.language,
        }),
      )
      .then((view) => {
        if (alive) {
          setWorkbenchHasContent(view.conversationView?.hasContent ?? true);
          followupContexts.current =
            view.conversationView?.followupContexts ?? [];
          setVisibleFollowupContexts(followupContexts.current);
          const key = view.conversationView?.workspaceKey;
          if (
            workbenchView.conversationView?.nativeComposer &&
            key &&
            view.conversationView?.composerDrafts
          ) {
            reconcileUnsentComposerDrafts(
              projectId,
              { contributionId: workbenchView.id, workspaceKey: key },
              view.conversationView.composerDrafts.map((draft) => draft.id),
            );
          }
          setActiveComposerDraft((current) =>
            current &&
            current.projectId === projectId &&
            current.workbenchId === workbenchView.id &&
            current.workspaceKey === key &&
            view.conversationView?.composerDrafts?.some(
              (item) => item.id === current.draftId,
            )
              ? current
              : undefined,
          );
          if (
            key &&
            workbenchWorkspace.current &&
            key !== workbenchWorkspace.current
          ) {
            setDetailOpen(false);
            setFocusedNativeMessage("");
            onNewConversation();
          }
          workbenchWorkspace.current = key;
          setWorkbenchBinding(
            key
              ? {
                  projectId,
                  contributionId: workbenchView.id,
                  workspaceKey: key,
                }
              : undefined,
          );
        }
      })
      .catch(() => {
        if (alive) setWorkbenchHasContent(true);
      });
    return () => {
      alive = false;
    };
  }, [
    workbenchView?.id,
    projectId,
    conversation?.id,
    conversation?.messages.length,
    conversation?.run?.status,
    i18n.language,
    revisions[workbenchView?.owner ?? ""],
    revisions["*"],
  ]);
  const [conversationViewId, setConversationViewId] = useState("");
  useEffect(() => setConversationViewId(""), [projectId]);
  const conversationViews = workbenchItems.filter(
    (item) =>
      item.conversationView &&
      item.conversationView.placement !== "workbench" &&
      item.hostRenderer,
  );
  const activeConversationView =
    workbenchView ??
    conversationViews.find((item) => item.id === conversationViewId);
  const canvasOnly = workbenchView?.conversationView?.canvasOnly === true;
  const roleExecution =
    conversation?.executionBinding?.execution ??
    conversation?.delegateExecution;
  const selection =
    !activeComposerDraft &&
    roleExecution &&
    conversationModelLocked(conversation)
      ? listedSelection(roleExecution.selection)
      : workbenchView
        ? nextModel
        : sessionModel;
  const selectedProfile = profiles.find(
    (profile) => profile.id === selection.profileId,
  );
  const launchApprovalMode = activeComposerDraft
    ? undefined
    : launchedAgentApprovalMode(conversation?.launchApproval, selectedProfile);
  const statusProfileId = selection.profileId;
  const statusRemoteWorkspace = (visibleWorkspace?.path ?? conversation?.workspaceBinding?.path)?.startsWith("ssh://");
  useLayoutEffect(() => {
    onStatusModelChange?.(statusProfileId, statusRemoteWorkspace);
  }, [onStatusModelChange, statusProfileId, statusRemoteWorkspace]);
  const advancedModeAvailable =
    !activeComposerDraft &&
    !roleExecution &&
    (selectedProfile?.connection?.kind !== "agent" ||
      selectedProfile.connection.adapterId === "codex");
  useEffect(() => {
    if (!advancedModeAvailable) setExecutionMode("default");
  }, [advancedModeAvailable]);
  const nativeRoleTask =
    !!roleExecution &&
    !conversation?.delegationSource &&
    conversation?.scheduledSource?.conversationMode === "native";
  const roleName = roleExecution?.roleName?.trim();
  const source = conversation?.scheduledSource;
  const sourcePresentation = source?.presentation;
  const sourceLabel = sourcePresentation
    ? localizeMetadata(
        { ...sourcePresentation, title: sourcePresentation.label },
        i18n.language,
      ).title
    : nativeRoleTask
      ? roleName
        ? t("conversation.roleTaskSourceNamed", { name: roleName })
        : t("conversation.roleTaskSource")
      : t("conversation.scheduledSource");
  const sourceHeader =
    source &&
    headerItems.find(
      (item) => item.id === source.workbenchId && item.owner === source.owner,
    );
  const sourceWorkbench =
    source &&
    workbenchItems.find(
      (item) => item.id === source.workbenchId && item.owner === source.owner,
    );
  const sourcePanelTarget = source?.presentation?.panel;
  const sourcePanel =
    sourcePanelTarget &&
    panelItems.find(
      (item) => item.id === sourcePanelTarget.id && item.owner === source?.owner,
    );
  const sourceBadge =
    presentation.showSourceBadge === false ? null : (
      <ConversationSourceBadges
        executorName={conversation?.executionBinding?.name}
        sourceLabel={source ? sourceLabel : undefined}
        sourceIcon={
          sourcePresentation?.icon ?? (nativeRoleTask ? "role" : "clock")
        }
        openSourceLabel={t("conversation.openTaskSource", {
          name: sourceLabel,
        })}
        onOpenSource={
          source && (sourceHeader || sourcePanel || sourceWorkbench)
            ? () => {
                if (sourceHeader) openPluginUi(sourceHeader.id);
                else if (sourcePanel && sourcePanelTarget)
                  panels.open(
                    sourcePanel.id,
                    sourceLabel,
                    sourcePanelTarget.resource,
                    undefined,
                    "right",
                  );
                else onOpenScheduledTask(source);
              }
            : undefined
        }
      />
    );
  const taskSource =
    roleExecution &&
    !conversation?.delegationSource &&
    conversation?.scheduledSource?.conversationMode !== "native"
      ? conversation?.scheduledSource
      : undefined;
  const taskWorkbench =
    taskSource &&
    workbenchItems.find(
      (item) =>
        item.id === taskSource.workbenchId &&
        item.owner === taskSource.owner &&
        item.hostRenderer,
    );
  const [taskTranscript, setTaskTranscript] = useState(false);
  useEffect(() => setTaskTranscript(false), [conversation?.id]);
  const [stageMode, setStageMode] = useState(
    () => localStorage.getItem("yomni.conversation-stage") === "on",
  );
  const stagePanel = panelItems.find(
    (item) =>
      item.stageId === stageDescriptor?.id &&
      item.owner === stageDescriptor?.owner,
  );
  const stageTab = stageDescriptor
    ? panels.stages?.find((tab) => tab.stageId === stageDescriptor.id)
    : undefined;
  const stagePlacement = stageTab ? "sidebar" : "immersive";
  const embedded =
    !!stageDescriptor?.stage?.embedded && (stageMode || !!stageTab);
  const immersive =
    !activeConversationView && embedded && !stageTab && stageMode;
  const stageActive =
    !activeConversationView && (stageMode || !!stageTab) && !!stageDescriptor;
  const stageHome = useRef<HTMLElement>(null);
  const [stageElement] = useState(() => {
    const element = document.createElement("div");
    element.className = "stage-surface";
    return element;
  });
  const moveStage = (target: HTMLElement | null | undefined) => {
    if (!target || stageElement.parentElement === target) return;
    // Chromium state-preserving moves keep the iframe's browsing context and WebGL alive.
    if (stageElement.isConnected && "moveBefore" in target)
      (
        target as HTMLElement & {
          moveBefore(node: Node, child: Node | null): void;
        }
      ).moveBefore(stageElement, null);
    else target.appendChild(stageElement);
  };
  useLayoutEffect(() => {
    if (embedded)
      moveStage(
        stageTab
          ? panels.stageTargets.get(stageTab.stageId!)
          : stageHome.current,
      );
  }, [embedded, stageTab, panels.stageTargets]);
  const [composerCollapsed, setComposerCollapsed] = useState(false);
  const [stageModal, setStageModal] = useState(false);
  const [composerHeight, setComposerHeight] = useState(150);
  const composerRef = useRef<HTMLDivElement>(null);
  const composerDockHeight = useRef(0);
  const composerResize = useRef<ResizeObserver | undefined>(undefined);
  const mountComposerDock = useCallback((element: HTMLDivElement | null) => {
    composerResize.current?.disconnect();
    composerResize.current = undefined;
    composerRef.current = element;
    if (!element) return;
    const applyHeight = () => element.style.setProperty(
      "--conversation-composer-height",
      `${composerDockHeight.current}px`,
    );
    applyHeight();
    const observer = new ResizeObserver(([entry]) => {
      const size = entry?.borderBoxSize?.[0]?.blockSize;
      const height = size === undefined ? element.offsetHeight : Math.round(size);
      if (
        height > 0 && height !== composerDockHeight.current &&
        element.classList.contains("conversation-composer-reserved") &&
        element.querySelector('.composer:not([data-editor-active="false"] *)')
      ) {
        composerDockHeight.current = height;
        applyHeight();
      }
      // Only the immersive stage needs this measurement in React.
      if (immersive) setComposerHeight(height + 28);
    });
    observer.observe(element);
    composerResize.current = observer;
  }, [immersive]);
  const setPlacement = (value: "immersive" | "sidebar") => {
    if (value === "sidebar" && stagePanel) {
      panels.open(
        stagePanel.id,
        localizeMetadata(stagePanel.launcher!, i18n.language).title,
      );
      setStageMode(false);
      localStorage.setItem("yomni.conversation-stage", "off");
    } else if (value === "immersive") {
      moveStage(stageHome.current);
      if (stageTab) panels.close(stageTab.key);
      if (panels.visible) panels.toggle();
      setStageMode(true);
      localStorage.setItem("yomni.conversation-stage", "on");
    }
  };
  const [focusedNativeMessage, setFocusedNativeMessage] = useState("");
  const pendingFocus = useRef<
    { sessionId: string; messageId: string } | undefined
  >(undefined);
  const focusedSourceMessage = useMemo(
    () => focusedNativeMessage
      ? conversation?.messages.find((message) => message.id === focusedNativeMessage)
      : undefined,
    [conversation?.messages, focusedNativeMessage],
  );
  const draftMessageId =
    focusedSourceMessage?.role === "user" && conversation &&
    (!pendingFocus.current ||
      pendingFocus.current.sessionId === conversation.id)
      ? focusedNativeMessage
      : lastUserMessage?.id;
  const nodeDraftScope =
    workbenchView &&
    workbenchBinding?.projectId === projectId &&
    workbenchBinding.contributionId === workbenchView.id
      ? {
          contributionId: workbenchView.id,
          workspaceKey: workbenchBinding.workspaceKey,
          ...(activeComposerDraft
            ? { draftId: activeComposerDraft.draftId }
            : draftMessageId
              ? { messageId: draftMessageId }
              : {}),
        }
      : undefined;
  const reserveComposerSpace =
    !immersive &&
    !workbenchView &&
    !activeComposerDraft;
  const {
    input,
    setInput,
    attachments,
    setAttachments,
    restore,
    restoreQueue,
    references,
    setReferences,
    turnAgent,
    setTurnAgent,
    skill,
    setSkill,
  } = useComposerDraft(
    drafts,
    !workbenchView ? (presentation.contextKey ?? projectId) : projectId,
    activeComposerDraft ? undefined : conversation?.id,
    nodeDraftScope,
    draftGeneration,
    conversation?.sideConversation?.persistence === "temporary",
  );
  const followupDraftState = useRef({
    input,
    attachments,
    sessionId: conversation?.id,
    messageId: draftMessageId,
  });
  followupDraftState.current = {
    input,
    attachments,
    sessionId: conversation?.id,
    messageId: draftMessageId,
  };
  const [error, setError] = useState("");
  const detailLayout = useWorkbenchDetailLayout(
    workbenchView ? detailWidthKey(projectId, workbenchView.id) : undefined,
    i18n.language.startsWith("zh"),
    setError,
  );
  const [pending, setPending] = useState(false);
  const [submission, setSubmission] = useState<PendingMessage>();
  const [unconfirmed, setUnconfirmed] = useState<readonly PendingMessage[]>([]);
  const pendingRef = useRef(false);
  const environmentActions = useMemo(
    () => new Set<Promise<boolean>>(),
    [projectId, conversation?.id, draftGeneration],
  );
  const followupStageAttempt = useRef("");
  function followupStageKey(
    values: readonly import("@yomni/contracts").ComposerContextReference[],
  ) {
    const source = followupDraftState.current;
    const graph = followupContexts.current.find(
      (item) =>
        item.sessionId === source.sessionId &&
        item.messageId === source.messageId,
    )?.reference;
    return JSON.stringify([
      projectId,
      workbenchView?.id,
      workbenchBinding?.workspaceKey,
      source.sessionId,
      source.messageId,
      graph?.revision,
      values
        .filter((value) =>
          value.providerId.startsWith(workbenchView?.owner + "."),
        )
        .map(({ providerId, resourceId, revision }) => ({
          providerId,
          resourceId,
          revision,
        })),
    ]);
  }
  async function synchronizeDraftReferences(
    draft: import("@yomni/contracts").NativeComposerDraftBinding,
    values: readonly import("@yomni/contracts").ComposerContextReference[],
  ) {
    const actionId = workbenchView?.conversationView?.draftReferencesAction;
    if (!actionId || !workbenchView) return draft;
    const current = () => {
      const scope = activeRoleScope.current,
        active = activeComposerDraftRef.current;
      return (
        !!scope &&
        scope.projectId === draft.projectId &&
        scope.contributionId === draft.workbenchId &&
        scope.workspaceKey === draft.workspaceKey &&
        active?.draftId === draft.draftId &&
        active.surfaceId === draft.surfaceId
      );
    };
    const binding = await syncWorkbenchDraftReferences(
      {
        request: {
          id: draft.workbenchId,
          ...(draft.projectId ? { projectId: draft.projectId } : {}),
          sessionId: "",
          locale: i18n.language,
        },
        actionId,
        binding: draft,
        references: values.filter((value) =>
          value.providerId.startsWith(workbenchView.owner + "."),
        ),
      },
      {
        request: (request) =>
          applicationPlatform().ui.uiRequest(domainUiRequest(request)),
        current,
      },
    );
    if (!current())
      throw new Error("Draft workspace changed before rebinding references");
    // Refresh the main-process binding through its existing authorized focus protocol.
    await applicationPlatform().surfaces.composerWorkbenchCall(
      binding.surfaceId,
      {
        kind: "focusDraft",
        input: {
          workspaceKey: binding.workspaceKey,
          draftId: binding.draftId,
          revision: binding.revision,
        },
      },
    );
    if (!current())
      throw new Error("Draft workspace changed while rebinding references");
    setActiveComposerDraft(binding);
    return binding;
  }
  async function changeReferences(
    values: readonly import("@yomni/contracts").ComposerContextReference[],
  ) {
    if (pendingRef.current) return;
    const draft = activeComposerDraft;
    if (draft && composerDraftStartBlocked(draft)) return;
    setReferences(values);
    if (!draft) {
      const stageAction = workbenchView?.conversationView?.followupStageAction;
      const source = followupDraftState.current;
      const graph = followupContexts.current.find(
        (item) =>
          item.sessionId === source.sessionId &&
          item.messageId === source.messageId,
      )?.reference;
      const graphReferences = values.filter((value) =>
        value.providerId.startsWith(workbenchView?.owner + "."),
      );
      if (
        !stageAction ||
        !workbenchView ||
        !workbenchBinding ||
        !source.sessionId ||
        !source.messageId ||
        !graph ||
        !graphReferences.length
      )
        return;
      const scope = { ...workbenchBinding },
        workbench = workbenchView;
      const stageDraftId = crypto.randomUUID();
      followupStageAttempt.current = followupStageKey(values);
      const current = () => {
        const active = activeRoleScope.current,
          latest = followupDraftState.current;
        return (
          active?.projectId === scope.projectId &&
          active.contributionId === scope.contributionId &&
          active.workspaceKey === scope.workspaceKey &&
          latest.sessionId === source.sessionId &&
          latest.messageId === source.messageId &&
          (!activeComposerDraftRef.current ||
            activeComposerDraftRef.current.draftId === stageDraftId)
        );
      };
      pendingRef.current = true;
      setPending(true);
      setError("");
      try {
        const resolved = await scopedComposer(projectId, source.sessionId).call(
          {
            id: graph.providerId,
            operation: "resolve",
            request: {
              locale: i18n.language,
              query: "",
              resourceId: graph.resourceId,
            },
          },
        );
        if (!current())
          throw new Error("Follow-up workspace changed while reading sources");
        if (!resolved || Array.isArray(resolved) || !("text" in resolved))
          throw new Error("Follow-up graph context unavailable");
        if (!followupNeedsDraft(graph, resolved, graphReferences)) return;
        const pinned = graphReferences.map((reference) => {
          if (!reference.revision)
            throw new Error("Follow-up source must have a fixed revision");
          return {
            providerId: reference.providerId,
            resourceId: reference.resourceId,
            revision: reference.revision,
          };
        });
        const latest = followupDraftState.current;
        await stageWorkbenchDraft(
          {
            request: {
              id: workbench.id,
              projectId,
              sessionId: source.sessionId,
              locale: i18n.language,
            },
            workspaceKey: scope.workspaceKey,
            actionId: stageAction,
            draftId: stageDraftId,
            source: {
              sessionId: source.sessionId,
              messageId: source.messageId,
            },
            references: pinned,
            draft: {
              input: latest.input,
              attachments: latest.attachments,
              references: values,
              execution: {
                selection,
              },
            },
          },
          {
            request: (request) =>
              applicationPlatform().ui.uiRequest(domainUiRequest(request)),
            current,
            persist: (draftId, value) => {
              if (
                !updateComposerDraft(
                  composerScopedDraftKey(projectId, undefined, {
                    contributionId: workbench.id,
                    workspaceKey: scope.workspaceKey,
                    draftId,
                  }),
                  value,
                )
              )
                return false;
              return updateComposerDraft(
                composerNodeDraftKey(projectId, source.sessionId!, {
                  contributionId: workbench.id,
                  workspaceKey: scope.workspaceKey,
                  messageId: source.messageId!,
                }),
                { input: "", attachments: [], references: [] },
              );
            },
          },
        );
        setDetailOpen(false);
      } catch (cause) {
        setError(String(cause));
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
      return;
    }
    if (!workbenchView?.conversationView?.draftReferencesAction) return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    try {
      await synchronizeDraftReferences(draft, values);
    } catch (cause) {
      setError(String(cause));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  const messagesRef = useRef<HTMLDivElement>(null);
  const restoredViewports = useRef(new WeakSet<HTMLDivElement>());
  const retainedReading = useRef(false);
  const stickToBottom = useRef(true);
  const readingHistory = useRef(false);
  const readingScope =
    conversation && !conversationPending && !workbenchView && !stageActive
      ? JSON.stringify([accountKey, conversation.id])
      : undefined;
  const savedReadingPosition = useMemo(
    () => conversationReadingPosition(readingScope),
    [readingScope, selectionGeneration],
  );
  const recordedReadingPosition = useMemo(
    () =>
      savedReadingPosition &&
      conversation?.messages.some(
        (message) => message.id === savedReadingPosition.messageId,
      )
        ? savedReadingPosition
        : undefined,
    [conversation?.messages, savedReadingPosition],
  );
  const readingPosition =
    sourceTarget?.sessionId !== conversation?.id &&
    attentionTarget?.sessionId !== conversation?.id
      ? recordedReadingPosition
      : undefined;
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailFullConversation, setDetailFullConversation] = useState(false);
  const [detailComposerHost, setDetailComposerHost] =
    useState<HTMLDivElement | null>(null);
  useEffect(() => {
    setActiveComposerDraft(undefined);
    setDraftComposerHost(undefined);
  }, [projectId, workbenchView?.id, workbenchBinding?.workspaceKey]);
  useEffect(
    () =>
      applicationPlatform().surfaces.onFocusComposerDraft((binding) => {
        if (
          !workbenchView?.conversationView?.nativeComposer ||
          binding.projectId !== projectId ||
          binding.workbenchId !== workbenchView.id ||
          binding.workspaceKey !== workbenchWorkspace.current
        )
          return;
        setActiveComposerDraft(binding);
      }),
    [
      projectId,
      workbenchView?.id,
      workbenchView?.conversationView?.nativeComposer,
    ],
  );
  useEffect(() => {
    setDetailOpen(false);
    pendingFocus.current = undefined;
  }, [projectId, workbenchView?.id]);
  useEffect(() => {
    const target = pendingFocus.current;
    setFocusedNativeMessage(
      target && target.sessionId === conversation?.id ? target.messageId : "",
    );
  }, [projectId, conversation?.id]);
  useEffect(
    () =>
      applicationPlatform().surfaces.onFocusConversationMessage((value) => {
        if (value.projectId !== projectId || !activeConversationView) return;
        if (value.mode === "select" && !detailOpen) return;
        setActiveComposerDraft(undefined);
        setDetailOpen(true);
        setDetailFullConversation(false);
        if (value.sessionId !== conversation?.id) {
          if (!workbenchView) return;
          pendingFocus.current = value;
          void onOpenConversation(
            value.sessionId as import("@yomni/contracts").SessionId,
          ).catch((cause) => setError(String(cause)));
          return;
        }
        pendingFocus.current = value;
        setFocusedNativeMessage(value.messageId);
        readingHistory.current = true;
        requestAnimationFrame(() => {
          const target = Array.from(
            messagesRef.current?.querySelectorAll<HTMLElement>(
              "[data-message-id]",
            ) ?? [],
          ).find((element) => element.dataset.messageId === value.messageId);
          if (target && messagesRef.current)
            messagesRef.current.scrollTop +=
              target.getBoundingClientRect().top -
              messagesRef.current.getBoundingClientRect().top;
          target?.focus({ preventScroll: true });
        });
      }),
    [
      projectId,
      conversation?.id,
      activeConversationView?.id,
      workbenchView,
      onOpenConversation,
      detailOpen,
    ],
  );
  useLayoutEffect(() => {
    if (!focusedNativeMessage) return;
    const target = Array.from(
      messagesRef.current?.querySelectorAll<HTMLElement>("[data-message-id]") ??
        [],
    ).find((element) => element.dataset.messageId === focusedNativeMessage);
    if (target && messagesRef.current)
      messagesRef.current.scrollTop +=
        target.getBoundingClientRect().top -
        messagesRef.current.getBoundingClientRect().top;
  }, [focusedNativeMessage, conversation?.id]);
  const { follow } = useInputPreferences();
  const scrollToPending = useCallback(() => {
    const element = messagesRef.current;
    if (element && follow && !readingHistory.current && stickToBottom.current)
      alignConversationEnd(element);
  }, [follow]);
  const isFollowingOutput = useCallback((element: HTMLElement) =>
    follow && !readingHistory.current && stickToBottom.current && isConversationEndScroll(element),
  [follow]);
  const isCurrentTranscript = useStableEvent(
    (sessionId: string | undefined) => sessionId === conversation?.id,
  );
  const onTranscriptPendingChange = useCallback(() => {
    if ((!paneVisible || paneVisible()) && isCurrentTranscript(conversation?.id)) scrollToPending();
  }, [conversation?.id, paneVisible, isCurrentTranscript, scrollToPending]);
  const terminalOutputsBySession = useMemo(
    () => new Map<string | undefined, ConversationTerminalOutputStore>(),
    [accountKey, projectId, draftGeneration],
  );
  const terminalOutputs = useMemo(() => {
    const id = conversation?.id;
    const store = terminalOutputsBySession.get(id) ?? new ConversationTerminalOutputStore();
    terminalOutputsBySession.delete(id);
    terminalOutputsBySession.set(id, store);
    if (terminalOutputsBySession.size > 2)
      terminalOutputsBySession.delete(terminalOutputsBySession.keys().next().value);
    return store;
  }, [conversation?.id, terminalOutputsBySession]);
  const runError = error || (
    conversation?.run?.status === "interrupted" ? "" : stream.error
  );
  const connectionError = modelRunError(runError);
  const saveIssue = runSaveIssue(runError);
  const displayedRunError = saveIssue
    ? t(`conversation.saveError.${saveIssue}`, { defaultValue: runError })
    : connectionError
      ? t(`conversation.modelError.${connectionError}`)
      : runError;
  const localSend = useRef<SentDraft>(undefined);
  const sentDraft = !conversation && firstSend ? firstSend : localSend;
  const sendForRun = (runId: string) =>
    firstSend?.current?.receipt?.runId === runId ? firstSend : sentDraft;
  const escapeStops = useRef(new Set<string>());
  const draftScope = presentation.contextKey ?? projectId;
  const retractionContext = useRef({ projectId, draftScope, draftGeneration, sessionId: conversation?.id });
  retractionContext.current = { projectId, draftScope, draftGeneration, sessionId: conversation?.id };
  const scheduleDraft = useRef({ input, attachments, references, skill });
  scheduleDraft.current = { input, attachments, references, skill };
  const canScheduleMessage = !turnAgent && !workbenchView && !activeComposerDraft && !sidePanel &&
    !conversationPending && !conversation?.scheduledSource && !conversation?.delegateExecution &&
    !conversation?.delegationSource && conversation?.sideConversation?.persistence !== "temporary";
  const scheduleMessage = useStableEvent(async (request: { id: string; at: string }) => {
    const content = input;
    if (!canScheduleMessage || pendingRef.current || executionMode !== "default" ||
        !content.trim() || attachments.length || references.length || skill ||
        content.includes(composerSkillMarker) || !modelAvailable(profiles, selection))
      throw new Error("Schedule a plain-text message from an available chat");
    const owner = retractionContext.current;
    const scopeProject = conversation ? conversation.projectId : domainProjectId(projectId);
    const payload: ScheduleChatMessageInput = { ...request, content, selection };
    pendingRef.current = true;
    setPending(true);
    try {
      if (environmentActions.size && !(await Promise.all(environmentActions)).every(Boolean))
        throw new Error("Save the environment selection before scheduling a message");
      await createFrontendServiceHandle(platform.services, "scheduledMessages").call("create", payload, {
        ...(scopeProject ? { projectId: scopeProject } : {}),
        ...(owner.sessionId ? { sessionId: owner.sessionId } : {}),
      });
      const current = retractionContext.current;
      const latest = scheduleDraft.current;
      if (owner.projectId === current.projectId && owner.draftScope === current.draftScope &&
          owner.draftGeneration === current.draftGeneration && owner.sessionId === current.sessionId &&
          latest.input === content && !latest.attachments.length && !latest.references.length && !latest.skill)
        setInput("");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  });
  const activeSend = stream.runId ? sendForRun(stream.runId).current : undefined;
  if (
    activeSend?.receipt && activeSend.receipt.runId === stream.runId &&
    (stream.content.trim() || stream.toolCalls.length || stream.toolResults.size ||
      stream.activityMessages?.some((item) => item.content.trim() || item.toolCalls?.length))
  )
    activeSend.visible = true;
  const stopFromComposer = useStableEvent((runId: import("@yomni/contracts").RunId) => {
    if (escapeStops.current.has(runId)) return;
    escapeStops.current.add(runId);
    const owner = sendForRun(runId);
    const candidate = owner.current;
    const receipt = candidate?.receipt;
    void (async () => {
      if (!candidate || receipt?.runId !== runId) {
        await runApi.cancel(runId);
        return;
      }
      const sessionId = receipt.sessionId as import("@yomni/contracts").SessionId;
      const key = composerDraftKey(candidate.scope, sessionId);
      const stillCurrent = () => {
        const value = retractionContext.current;
        return !drafts.signal.aborted &&
          owner.current === candidate && !candidate.visible &&
          value.projectId === candidate.project && value.draftScope === candidate.scope &&
          value.draftGeneration === candidate.generation &&
          (firstSend ? firstSend.activeSession() : value.sessionId) === sessionId;
      };
      const restored = await retractEarlySend({
        runId,
        requestCancellation: () => runApi.cancel(runId),
        read: () => services.conversations.getForDisplay(sessionId),
        stage: () => drafts.stageEmptyComposerDraft?.(key, candidate.original),
        consume: (messageId) => services.conversations.retractCancelledInput(
          sessionId, domainProjectId(candidate.project), runId, messageId,
        ),
        current: stillCurrent,
      });
      if (restored) {
        // Once the real message is removed, its optimistic placeholder would
        // otherwise match the last user message again.
        if (owner.current === candidate) setSubmission(undefined);
        await onRefresh();
      }
    })().catch((error) => {
      console.warn("Could not confirm early message retraction", error);
      setError(t("conversation.retractionFailed"));
    }).finally(() => {
      escapeStops.current.delete(runId);
      if (owner.current === candidate && receipt?.runId === runId)
        owner.current = undefined;
    });
  });
  const resumable = resumableRun(conversation);
  const currentInterruption = runInterruption(conversation?.run);
  const interruptedTools = resumable ? conversation?.toolExecution : undefined;
  const restoredFollowupKey = followupStageKey(references);
  useEffect(() => {
    // Rehydrated mentions use the same staging path once; failures never auto-retry.
    if (
      !activeComposerDraft &&
      !pending &&
      !running &&
      !workbenchBusy &&
      references.length &&
      followupStageAttempt.current !== restoredFollowupKey
    )
      void changeReferences(references);
  }, [
    restoredFollowupKey,
    activeComposerDraft?.draftId,
    pending,
    running,
    workbenchBusy,
  ]);
  const interactions = useMemo(() => running
    ? stream.toolCalls.filter(
        (call) =>
          !stream.toolResults.has(call.id) &&
          tools.some(
            (tool) =>
              tool.id === call.name.replace(/-/g, "_") &&
              tool.executionKind === "interaction",
          ),
      )
    : [], [running, stream.toolCalls, stream.toolResults, tools]);
  const toggleStage = () => {
    if (stageTab) {
      setPlacement("immersive");
      return;
    }
    const next = !stageMode;
    setStageMode(next);
    localStorage.setItem("yomni.conversation-stage", next ? "on" : "off");
  };
  const visibleMessages = useMemo(() => {
    const history = conversation?.messages ?? [];
    const inherited = conversation?.sideConversation?.inheritedMessageCount ?? 0;
    const saved = inherited ? history.slice(inherited) : history;
    if (!stream.savedMessages?.length && !interruptedTools) return saved;
    const additions = [
      ...(stream.savedMessages ?? []),
      ...(interruptedTools ? [interruptedTools.assistant, ...interruptedTools.results] : []),
    ];
    const ids = new Set(history.map(({ id }) => id));
    return [...saved, ...additions.filter(({ id }) => {
      if (ids.has(id)) return false;
      ids.add(id);
      return true;
    })];
  }, [conversation?.messages, conversation?.sideConversation?.inheritedMessageCount, stream.savedMessages, interruptedTools]);
  const inputHistory = useMemo(
    () =>
      (activeComposerDraft ? [] : (conversation?.messages ?? []).slice(conversation?.sideConversation?.inheritedMessageCount ?? 0))
        .filter(
          (message) =>
            message.role === "user" &&
            !message.delegationReport &&
            message.content,
        )
        .map((message) => displayMessageContent(message))
        .reverse(),
    [activeComposerDraft, conversation?.messages, conversation?.sideConversation?.inheritedMessageCount],
  );
  const pendingMessages = useMemo(() => {
    const lastUser = visibleMessages.findLast(
      (message) => message.role === "user" && !message.delegationReport,
    );
    const visible = (item: PendingMessage) =>
      item.sessionId === conversation?.id && item.previousUserId === lastUser?.id;
    const uncertain = unconfirmed.filter(visible);
    const pending = submission && visible(submission) ? submission : undefined;
    if (!uncertain.length && !pending) return { messages: visibleMessages, unknown: false };
    const messages = [...visibleMessages, ...uncertain.map((item) => item.message)];
    if (pending) messages.push(pending.message);
    return { messages, unknown: !!uncertain.length };
  }, [visibleMessages, submission, unconfirmed, conversation?.id]);
  const optimisticMessages = pendingMessages.messages;
  const [findSession, setFindSession] = useState<string>();
  const [findMatch, setFindMatch] = useState<ConversationFindTarget>();
  const findInput = useRef<HTMLInputElement>(null);
  const canFind =
    !!conversation?.id &&
    !conversationPending &&
    !workbenchView &&
    !activeConversationView &&
    !stageActive &&
    !immersive &&
    !taskSource;
  const findOpen = canFind && findSession === conversation?.id;
  const activeFindMatch = findOpen ? findMatch : undefined;
  const sourceToolCallId = useMemo(() => {
    if (!sourceTarget || sourceTarget.sessionId !== conversation?.id) return;
    return conversationSourceOutputCallId(
      visibleMessages,
      sourceTarget.messageId,
      sourceTarget.matchText,
      tools,
    );
  }, [sourceTarget, conversation?.id, visibleMessages, tools]);
  const sourceOutputMatch = useMemo(
    () => sourceTarget && sourceToolCallId
      ? {
          messageId: sourceTarget.messageId,
          occurrence: 0,
          toolCallId: sourceToolCallId,
          part: "output" as const,
        }
      : undefined,
    [sourceTarget, sourceToolCallId],
  );
  const showFind = () => {
    if (!canFind) return;
    if (findOpen) {
      findInput.current?.focus();
      findInput.current?.select();
    } else setFindSession(conversation?.id);
  };
  const closeFind = () => {
    setFindSession(undefined);
    setFindMatch(undefined);
    messagesRef.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    setFindSession(undefined);
    setFindMatch(undefined);
  }, [conversation?.id, sourceTarget?.key]);
  useEffect(() => {
    const viewport = messagesRef.current;
    if (!activeFindMatch || !viewport) return;
    readingHistory.current = true;
    stickToBottom.current = false;
    return revealConversationSource(viewport, { ...activeFindMatch, focus: false });
  }, [activeFindMatch]);
  useEffect(() => {
    setSubmission(undefined);
    setUnconfirmed((previous) => previous.length ? [] : previous);
  }, [projectId, draftGeneration, conversation?.id]);
  const scopedDetail = useMemo(
    () =>
      workbenchView && focusedNativeMessage && !detailFullConversation
        ? nativeDetailTurn(visibleMessages, focusedNativeMessage)
        : undefined,
    [
      workbenchView,
      focusedNativeMessage,
      detailFullConversation,
      visibleMessages,
    ],
  );
  const detailRunning = running && (!scopedDetail || scopedDetail.latest);
  const resumeAttempt = useRef<ReturnType<typeof beginContinuation> | undefined>(undefined);
  const [heldResume, setHeldResume] = useState<string>();
  useLayoutEffect(() => {
    setHeldResume(undefined);
    return () => {
      const attempt = resumeAttempt.current;
      if (!attempt) return;
      resumeAttempt.current = undefined;
      attempt.detach();
      pendingRef.current = false;
      setPending(false);
    };
  }, [accountKey, conversation?.id]);
  useLayoutEffect(() => {
    const attempt = resumeAttempt.current;
    if (!attempt) return;
    const run = conversation?.run;
    if (run?.submissionId && run.runId !== attempt.resumeRunId && run.submissionId !== attempt.submissionId) {
      // The user has issued a newer message while an earlier reply was late.
      resumeAttempt.current = undefined;
      attempt.detach();
      return;
    }
    attempt.publish(conversation);
  }, [conversation]);
  const resumeAvailable = !!resumable && heldResume !== resumable.runId && !running && !taskSource &&
    !activeComposerDraft && !conversation?.delegationSource &&
    (!scopedDetail || scopedDetail.latest);
  const [changingMode, setChangingMode] = useState(false);
  async function changeWorkMode(workMode: "coding" | "office") {
    if (changingMode || running || pending) return;
    setChangingMode(true);
    try {
      const id = conversation?.id ?? await onPrepareEnvironmentSession?.(true);
      if (!id) throw new Error("No workspace session");
      await conversationApi.update(id as import("@yomni/contracts").SessionId, { workMode });
      await onRefresh();
    } catch {
      setError(i18n.language.startsWith("zh")
        ? "请先选择项目或打开会话，然后重试切换工作模式。"
        : "Select a project or open a conversation, then try switching work modes again.");
    } finally {
      setChangingMode(false);
    }
  }
  const changeActions = useMemo(() => {
    const actions = new Map<string, { label: string; onSelect: () => void }>();
    if (conversation?.workMode === "office") return actions;
    const label = i18n.language.startsWith("zh") ? "查看此轮变更" : "View changes for this turn";
    for (const { user, steps } of groupTurns(scopedDetail?.messages ?? optimisticMessages)) {
      if (!user) continue;
      const changes = steps.findLast((message) => message.changes?.length)?.changes?.[0];
      if (changes)
        actions.set(user.id, {
          label,
          onSelect: () => panels.open(changes.panelId, label, changes.resource),
        });
    }
    return actions;
  }, [scopedDetail?.messages, optimisticMessages, i18n.language, panels.open, conversation?.workMode]);
  useLayoutEffect(() => {
    stickToBottom.current = !readingPosition;
    readingHistory.current = !!readingPosition;
  }, [conversation?.id, draftGeneration, selectionGeneration, readingPosition]);
  useEffect(() => {
    setError("");
    setComposerCollapsed(false);
  }, [conversation?.id, draftGeneration, selectionGeneration, readingPosition]);
  useLayoutEffect(() => {
    const viewport = messagesRef.current;
    if (!viewport) return;
    retainedReading.current = false;
    if (viewport.closest(".conversation-transcript-view")) {
      if (restoredViewports.current.has(viewport)) {
        retainedReading.current = true;
        return;
      }
      restoredViewports.current.add(viewport);
    }
    if (readingPosition) return restoreConversationReadingPosition(viewport, readingPosition);
  }, [conversation?.id, selectionGeneration, readingPosition]);
  useLayoutEffect(() => {
    const element = messagesRef.current;
    const content = element?.querySelector(".standard-conversation");
    if (!element || !content) return;
    if (retainedReading.current && !running) return;
    // Initial delivery runs after the first layout and before paint. Reading
    // scrollHeight in a separate microtask forces a second layout during mount.
    const observer = new ResizeObserver(scrollToPending);
    observer.observe(content);
    observer.observe(element);
    return () => observer.disconnect();
  }, [conversation?.id, scrollToPending, running]);
  useEffect(() => {
    const viewport = messagesRef.current;
    if (
      !viewport ||
      !sourceTarget ||
      sourceTarget.sessionId !== conversation?.id
    )
      return;
    readingHistory.current = true;
    stickToBottom.current = false;
    return revealConversationSource(viewport, { ...sourceTarget, ...sourceOutputMatch });
  }, [sourceTarget, sourceOutputMatch, conversation?.id, conversationPending, selectionGeneration]);

  useEffect(() => {
    if (!attentionTarget || attentionTarget.sessionId !== conversation?.id)
      return;
    const root = messagesRef.current?.closest(".workspace");
    if (!root) return;
    const focusPending = () => {
      const target = root.querySelector<HTMLElement>(
        ".yomni-agent-tool-approval:not([data-presented=false] *), .yomni-question-interaction[data-status='waiting']:not([data-presented=false] *)",
      );
      if (!target) return false;
      readingHistory.current = true;
      stickToBottom.current = false;
      target.scrollIntoView({ block: "center" });
      const control = target.querySelector<HTMLElement>(
        "button:not(:disabled), input:not(:disabled), textarea:not(:disabled)",
      );
      control?.focus({ preventScroll: true });
      return true;
    };
    if (focusPending()) return;
    scrollToPending();
    const observer = new MutationObserver(() => {
      if (focusPending()) observer.disconnect();
    });
    observer.observe(root, { childList: true, subtree: true });
    const timeout = window.setTimeout(() => observer.disconnect(), 8000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timeout);
    };
  }, [attentionTarget, conversation?.id]);

  const cumulative = useMemo(
    () => conversationMetrics(conversation),
    [conversation],
  );

  async function resolveReferences(
    content: string,
    values: readonly import("@yomni/contracts").ComposerContextReference[],
  ): Promise<string> {
    return resolveContextReferences(
      content,
      values,
      async (reference) => {
        const result = await scopedComposer(projectId, conversation?.id).call({
          id: reference.providerId,
          operation: "resolve",
          request: {
            locale: i18n.language,
            query: "",
            resourceId: reference.resourceId,
          },
        }).catch((cause) => {
          if (!connectorTarget(reference)) throw cause;
          throw new Error(i18n.language.startsWith("zh")
            ? "请检查「" + reference.title + "」的连接，或移除标签后重试。"
            : "Check the connection for “" + reference.title + "” or remove the tag and retry.");
        });
        if (!result || Array.isArray(result) || !("text" in result))
          throw new Error(t("conversation.contextUnavailable"));
        return connectorTarget(reference) ? { ...result, inlineToken: composerInlineToken(reference) } : result;
      },
      {
        unavailable: t("conversation.contextUnavailable"),
        changed: (reference) =>
          t("conversation.contextChanged", { name: reference.title }),
        limit: t("conversation.contextLimit"),
      },
    );
  }
  const nativeRequestGuard = useRef<
    (request: import("@yomni/contracts").NativeConversationRequest) => void
  >(() => {});
  const nativeRequestSelection = useRef(nextModel);
  nativeRequestSelection.current = nextModel;
  nativeRequestGuard.current = (request) => {
    if (
      !workbenchView?.conversationView?.nativeRequests ||
      request.projectId !== domainProjectId(projectId) ||
      request.workbenchId !== workbenchView.id ||
      request.workspaceKey !== workbenchWorkspace.current
    )
      throw new Error("Native conversation workspace changed");
    if (running || workbenchBusy)
      throw new Error(
        i18n.language.startsWith("zh")
          ? "请等待当前会话执行完成。"
          : "Wait for the current conversation to finish.",
      );
    if (turnAgent || input.trim() || attachments.length || references.length)
      throw new Error(
        i18n.language.startsWith("zh")
          ? "请先发送或清空当前草稿。"
          : "Send or clear the current draft first.",
      );
    const currentModel =
      readWorkbenchModel(
        workbenchModelKey(projectId, workbenchView.id, request.workspaceKey),
      ) ?? selectedModel;
    let requestedModel = currentModel;
    if (request.modelId) {
      const separator = request.modelId.indexOf("::");
      const profileId = request.modelId.slice(0, separator);
      const model = request.modelId.slice(separator + 2);
      const profile = profiles.find(
        (item) => item.id === profileId && item.enabled,
      );
      if (
        separator < 1 ||
        !profile ||
        ![profile.defaultModel, ...profile.models].includes(model)
      )
        throw new Error("Selected canvas model is unavailable");
      const effort = request.reasoningEffort ?? currentModel.reasoningEffort;
      if (!modelEfforts(profile, model).includes(effort))
        throw new Error("Selected reasoning effort is unavailable");
      requestedModel = { profileId, model, reasoningEffort: effort };
    }
    nativeRequestSelection.current = requestedModel;
    if (!modelAvailable(profiles, requestedModel))
      throw new Error(
        i18n.language.startsWith("zh")
          ? "请先选择可用的执行模型。"
          : "Select an available execution model first.",
      );
  };
  const nativeRequestHandler = useRef<
    (
      request: import("@yomni/contracts").NativeConversationRequest,
    ) => Promise<void>
  >(async () => {});
  const activeRoleScope = useRef(workbenchBinding);
  activeRoleScope.current = workbenchBinding;
  async function startWorkbenchConversation(
    content: string,
    selected: ModelSelection,
    attachmentIds: readonly string[],
    turnExecutor?: import("@yomni/contracts").ConversationExecutorRef,
    contextMode?: import("@yomni/contracts").StartRunInput["contextMode"],
    contextInput?: string,
    draftBinding?: import("@yomni/contracts").NativeComposerDraftBinding,
    mode = executionMode,
    hidden = false,
    workspace?: {
      path?: string | undefined;
      guard?: "ask" | "allow" | undefined;
    },
    preparation?: SendPreparation,
  ) {
    return {
      ...(await onSend(
        content,
        selected,
        attachmentIds,
        contextMode,
        contextInput,
        draftBinding,
        mode,
        hidden,
        workspace,
        turnExecutor,
        preparation,
      )),
    };
  }

  nativeRequestHandler.current = async (request) => {
    let reserved = false;
    let releaseDrafts: (() => void) | undefined;
    try {
      nativeRequestGuard.current(request);
      // Starting a native session replaces its input view. Keep the current
      // controller alive until the host has acknowledged the started run.
      releaseDrafts = drafts.retain();
      if (pendingRef.current)
        throw new Error("Native conversation request already pending");
      reserved = true;
      pendingRef.current = true;
      setPending(true);
      const content = await resolveReferences(
        request.content,
        request.references,
      );
      nativeRequestGuard.current(request);
      await applicationPlatform().surfaces.claimConversationRequest(
        request.requestId,
      );
      nativeRequestGuard.current(request);
      onNewConversation();
      setFocusedNativeMessage("");
      setDetailOpen(true);
      const started = await startWorkbenchConversation(
        request.contextInput ?? content,
        nativeRequestSelection.current,
        [],
        undefined,
        request.contextInput || request.references.length
          ? "compiled"
          : undefined,
        request.contextInput
          ? request.content
          : request.references.length
            ? request.content
            : undefined,
        undefined,
        executionMode,
        request.hidden === true,
        { path: request.workspacePath, guard: request.workspaceGuard },
      );
      await applicationPlatform().surfaces.completeConversationRequest(
        request.requestId,
        undefined,
        { sessionId: started.sessionId, runId: started.runId },
      );
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      await applicationPlatform()
        .surfaces.completeConversationRequest(
          request.requestId,
          message.slice(0, 2000) || "Native conversation request failed",
        )
        .catch(() => {});
    } finally {
      releaseDrafts?.();
      if (reserved) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  };
  useEffect(
    () =>
      applicationPlatform().surfaces.onConversationRequest((request) => {
        if (!paneVisible || paneVisible()) void nativeRequestHandler.current(request);
      }),
    [paneVisible],
  );
  function showSendError(text: string) {
    // The welcome page hides the transcript, including its inline alert.
    if (!lastUserMessage && !workbenchView && !sidePanel && onSendNotice) {
      void onSendNotice(text).catch((cause) =>
        services.diagnostics?.failure("conversation.start.notice", cause, 1, conversation?.id));
    } else setError(text);
  }
  async function send(
    override?: string,
    timing: "after-turn" | "steer" = "after-turn",
    modeOverride?: import("@yomni/contracts").StartRunInput["executionMode"],
    throwOnFailure = false,
  ): Promise<void> {
    if (conversationPending) {
      if (throwOnFailure) throw new Error(t("conversation.refreshFailed"));
      return;
    }
    const sideCommand = override === undefined && sideParent
      ? /^\/side(?:\s+([\s\S]*))?$/i.exec(input.trim())
      : null;
    const sendingAgent = override === undefined ? turnAgent : undefined;
    if (sendingAgent && (!canMentionAgent || sideCommand || modeOverride === "goal")) {
      const message = t("conversation.turnAgentConflict");
      setError(message);
      if (throwOnFailure) throw new Error(message);
      return;
    }
    if (sideCommand) {
      const question = sideCommand[1]?.trim() ?? "";
      try {
        if (await sideChat.open({ question, attachmentIds: question ? attachments.map((file) => file.id) : [] })) {
          setInput("");
          if (question) setAttachments([]);
        }
      } catch {
        setError(t("sideChat.openFailed"));
      }
      return;
    }
    const timingTraceId = crypto.randomUUID();
    const sendAt = performance.now();
    void recordWorkbenchTiming({
      phase: "renderer.send",
      traceId: timingTraceId,
      ...(conversation ? { sessionId: conversation.id } : {}),
    }).catch(() => {});
    if (workbenchView && !activeComposerDraft && (running || workbenchBusy))
      return;
    let draft = activeComposerDraft;
    if (draft && composerDraftStartBlocked(draft)) {
      setError(
        "Draft startup is uncertain or already started; review native conversations without resending",
      );
      return;
    }
    const selectedSkill = override === undefined ? skill : undefined;
    const skillInstruction = selectedSkill
      ? `Use the ${selectedSkill.name} skill for this request. First call skill_execute with skill=${selectedSkill.id}, then follow its instructions.`
      : "";
    let content = selectedSkill
      ? input.includes(composerSkillMarker)
        ? input.replace(composerSkillMarker, `\n${skillInstruction}\n`)
        : `${skillInstruction}\n\n${input}`
      : (override ?? input).replaceAll(composerSkillMarker, "");
    if (
      ((draft || !running) && !modelAvailable(profiles, selection)) ||
      (!(override ?? input).replace(/\uFFF9[^\uFFFB]*\uFFFB/g, "").trim() &&
        !attachments.length &&
        !references.some((ref) => !connectorTarget(ref)) &&
        !selectedSkill) ||
      pendingRef.current
    )
      return;
    if (!conversation && !workbenchView && !draft && requestProjectForNewConversation) {
      requestProjectForNewConversation({
        ...readComposerDraft(composerDraftKey(draftScope)),
        input,
        attachments,
        references,
        skill,
      });
      if (throwOnFailure) throw new Error(t("project.choose"));
      return;
    }
    pendingRef.current = true;
    if (workbenchView && !draft) setDetailOpen(true);
    setPending(true);
    setError("");
    const sendingAttachments = override === undefined ? attachments : [];
    if (!content.trim()) {
      const browser = sendingAttachments.some((file) => file.browserAnnotation);
      const code = sendingAttachments.some((file) => file.codeReviewAnnotation);
      const zh = i18n.language.startsWith("zh");
      if (code && browser) content = zh ? "请处理附带的批注。" : "Please address the attached feedback.";
      else if (code) content = zh ? "请处理代码批注。" : "Please address the code review comments.";
      else if (browser) content = zh ? "请查看网页批注。" : "Please review the browser annotations.";
    }
    const pendingMessage: PendingMessage | undefined = !draft && !workbenchView && !running
      ? {
        sessionId: conversation?.id,
        previousUserId: lastUserMessage?.id,
        message: {
          id: `sending:${crypto.randomUUID()}`,
          role: "user",
          ...(sendingAgent ? { turnAgent: sendingAgent } : {}),
          content: visibleComposerText(content),
          createdAt: new Date().toISOString(),
          ...(sendingAttachments.length
            ? { attachments: sendingAttachments }
            : {}),
        },
      }
      : undefined;
    if (pendingMessage) setSubmission(pendingMessage);
    const sourceMessageId = focusedNativeMessage || lastUserMessage?.id;
    const graphReference =
      draft?.reference ??
      (workbenchView && conversation
        ? followupContexts.current.find(
            (item) =>
              item.sessionId === conversation.id &&
              item.messageId === sourceMessageId,
          )?.reference
        : undefined);
    const sendingReferences = override === undefined ? references : [];
    const retractable: SentDraft | undefined =
      override === undefined && !draft && !running && !workbenchView &&
      conversation?.sideConversation?.persistence !== "temporary"
      ? {
          project: projectId,
          scope: draftScope,
          generation: draftGeneration,
          originSessionId: conversation?.id,
          original: {
            input,
            attachments: sendingAttachments,
            references: sendingReferences,
            ...(sendingAgent ? { turnAgent: sendingAgent } : {}),
            ...(selectedSkill ? { skill: selectedSkill } : {}),
          },
          requested: false,
          visible: false,
          ...(!sidePanel ? { preparation: new SendPreparation() } : {}),
        }
      : undefined;
    if (retractable) sentDraft.current = retractable;
    const preparation = retractable?.preparation;
    const prepare = <T,>(task: Promise<T>) => preparation?.wait(task) ?? task;
    let clearingDraft = override === undefined && !draft;
    try {
      if (clearingDraft) {
        setInput("");
        setAttachments([]);
        setReferences([]);
        if (sendingAgent) setTurnAgent(undefined);
        setSkill(undefined);
        clearingDraft = false;
      }
      stickToBottom.current = true;
      readingHistory.current = false;
      if (
        environmentActions.size &&
        !(await prepare(Promise.all(environmentActions))).every(Boolean)
      )
        throw new Error(
          i18n.language.startsWith("zh")
            ? "环境选择未保存，请重试后再发送。"
            : "The environment choice was not saved. Retry it before sending.",
        );
      if (draft)
        draft = await synchronizeDraftReferences(draft, sendingReferences);
      if (
        !draft &&
        graphReference &&
        workbenchView?.conversationView?.followupStageAction
      ) {
        const graphReferences = sendingReferences.filter((reference) =>
          reference.providerId.startsWith(workbenchView.owner + "."),
        );
        if (graphReferences.length) {
          const graph = await scopedComposer(projectId, conversation?.id).call({
            id: graphReference.providerId,
            operation: "resolve",
            request: {
              locale: i18n.language,
              query: "",
              resourceId: graphReference.resourceId,
            },
          });
          if (
            !graph ||
            Array.isArray(graph) ||
            !("text" in graph) ||
            followupNeedsDraft(graphReference, graph, graphReferences)
          )
            throw new Error(
              i18n.language.startsWith("zh")
                ? "多来源追问尚未转为画布草稿，请重新添加引用后发送。"
                : "Multi-source follow-up is not staged; re-add its references before sending.",
            );
        }
      }
      const resolvedContent = await prepare(resolveReferences(
        content,
        workbenchContextReferences(
          sendingReferences,
          draft?.reference ?? graphReference,
          draft?.consumedReferences,
        ),
      ));
      void recordWorkbenchTiming({
        phase: "renderer.references",
        traceId: timingTraceId,
        ...(conversation ? { sessionId: conversation.id } : {}),
        elapsedMs: Math.round(performance.now() - sendAt),
      }).catch(() => {});
      if (draft) {
        const scope = activeRoleScope.current;
        if (
          !scope ||
          scope.projectId !== draft.projectId ||
          scope.contributionId !== draft.workbenchId ||
          scope.workspaceKey !== draft.workspaceKey
        )
          throw new Error("Draft workspace changed before sending");
        claimComposerDraftStart(draft);
        onNewConversation();
        const started = await startWorkbenchConversation(
          resolvedContent,
          selection,
          sendingAttachments.map((item) => item.id),
          undefined,
          "compiled",
          content,
          draft,
        );
        startedComposerDrafts.current.add(draft.draftId);
        recordComposerDraftReceipt(draft, {
          sessionId: started.sessionId,
          runId: started.runId,
        });
        await applicationPlatform().surfaces.commitComposerDraft(draft, {
          sessionId: started.sessionId,
          runId: started.runId,
        });
        const submittedDraftId = draft.draftId;
        setActiveComposerDraft((current) =>
          current?.draftId === submittedDraftId ? undefined : current,
        );
        return;
      }
      if (workbenchView && conversation && focusedNativeMessage) {
        const history = conversation.messages;
        const index = history.findIndex(
          (message) => message.id === focusedNativeMessage,
        );
        const nextUser = history.findIndex(
          (message, position) => position > index && message.role === "user",
        );
        if (index >= 0 && nextUser > index) {
          const branchId = await onBranch(history[nextUser - 1]!.id, selection);
          if (!branchId)
            throw new Error("Conversation changed before branching");
        }
      }
      if (running && stream.runId && conversation) {
        await runApi.enqueue({
          runId: stream.runId,
          sessionId: conversation.id,
          projectId: conversation.projectId,
          content: resolvedContent,
          attachmentIds: sendingAttachments.map((item) => item.id),
          timing,
          ...(timing !== "steer" ? { selection } : {}),
        });
      } else {
        const started = await startWorkbenchConversation(
          resolvedContent,
          selection,
          sendingAttachments.map((item) => item.id),
          sendingAgent?.reference,
          graphReference ? "compiled" : undefined,
          graphReference ? content : undefined,
          undefined,
          modeOverride ?? executionMode,
          false,
          undefined,
          preparation,
        );
        if (retractable && sentDraft.current === retractable) {
          sentDraft.current.receipt = started;
          if (retractable.requested)
            stopFromComposer(started.runId as import("@yomni/contracts").RunId);
        }
      }
    } catch (cause) {
      if (cause instanceof UnconfirmedStart && retractable && pendingMessage) {
        // The start may already have reached the CLI. Keep its own bubble
        // available to copy, without putting a second copy into the editor.
        const ownsDraft = () => {
          const current = retractionContext.current;
          return sentDraft.current === retractable && !drafts.signal.aborted &&
            current.projectId === retractable.project && current.draftScope === retractable.scope &&
            current.draftGeneration === retractable.generation &&
            current.sessionId === retractable.originSessionId;
        };
        if (ownsDraft()) {
          setSubmission(undefined);
          setUnconfirmed((list) => [...list, pendingMessage]);
        }
        const forget = () => setUnconfirmed((list) => list.filter((entry) => entry !== pendingMessage));
        void cause.late?.then((receipt) => {
          forget();
          if (!ownsDraft()) return;
          retractable.receipt = receipt;
          if (retractable.requested)
            stopFromComposer(receipt.runId as import("@yomni/contracts").RunId);
        }, (failure: unknown) => {
          if (!(failure instanceof RefusedStart) || !ownsDraft()) return;
          sentDraft.current = undefined;
          const key = composerDraftKey(retractable.scope, retractable.originSessionId);
          if (drafts.stageEmptyComposerDraft?.(key, retractable.original)) {
            forget();
            showSendError(failure.message);
          } else {
            setError(t("conversation.startRestoreFailed"));
          }
        }).catch((error) => {
          void services.diagnostics?.failure("conversation.start.restore", error, 1, conversation?.id);
          setError(t("conversation.startRestoreFailed"));
        });
        if (throwOnFailure) throw cause;
        return;
      }
      if (sentDraft.current === retractable) sentDraft.current = undefined;
      if (clearingDraft) {
        void services.diagnostics?.failure("conversation.start.clear", cause, 1, conversation?.id);
        setError(t("conversation.startNotSent"));
        if (throwOnFailure) throw cause;
        return;
      }
      const unsent = cause instanceof UnsentMessage;
      if (unsent && cause.reason === "timeout") {
        void services.diagnostics?.record({
          operation: "conversation.start.prepare.timeout",
          level: "warn",
        }, conversation?.id);
      }
      if (override === undefined && !draft) {
        try {
          restore({
            input,
            attachments: sendingAttachments,
            references: sendingReferences,
            ...(sendingAgent ? { turnAgent: sendingAgent } : {}),
            ...(selectedSkill ? { skill: selectedSkill } : {}),
          });
        } catch (error) {
          // Leave the original text visible for copying if the draft owner failed.
          void services.diagnostics?.failure("conversation.start.restore", error, 1, conversation?.id);
          setError(t("conversation.startRestoreFailed"));
          if (throwOnFailure) throw cause;
          return;
        }
      }
      setSubmission(undefined);
      if (unsent) {
        if (cause.reason === "timeout") showSendError(t("conversation.startNotSent"));
      } else if (cause instanceof RefusedStart) {
        showSendError(cause.message);
      } else {
        setError(
          sendingAgent ? t("conversation.turnAgentFailed") :
          `${draft && startedComposerDrafts.current.has(draft.draftId) ? (i18n.language.startsWith("zh") ? "任务已启动，请勿重复发送。" : "Task started; do not resend. ") : ""}${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
      if (throwOnFailure) throw cause;
    } finally {
      preparation?.dispose();
      pendingRef.current = false;
      setPending(false);
    }
  }
  async function resumeInterruptedRun() {
    if (
      !resumeAvailable || !conversation || !resumable || conversationPending ||
      workbenchBusy || pendingRef.current || !modelAvailable(profiles, selection)
    )
      return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    const target = conversation;
    const warning = t("conversation.resumeUnconfirmed");
    const attempt = beginContinuation(services.runs, target, resumable.runId, selection, key => t(key),
      (stage, cause) => {
        const operation = "conversation.resume." + stage;
        if (cause !== undefined) void services.diagnostics?.failure(operation, cause, 1, target.id);
        else void services.diagnostics?.record({ operation, level: stage === "late" ? "info" : "warn" }, target.id);
      });
    resumeAttempt.current = attempt;
    const accepted = () => {
      if (resumeAttempt.current !== attempt) return;
      resumeAttempt.current = undefined;
      setHeldResume(resumable.runId);
      setError(current => current === warning ? "" : current);
      void onRefresh().catch(cause => {
        void services.diagnostics?.failure("conversation.resume.refresh", cause, 1, target.id);
      });
    };
    const rejected = (cause: unknown) => {
      if (resumeAttempt.current !== attempt) return;
      if (cause instanceof RefusedStart) {
        setHeldResume(undefined);
        setError(cause.message);
      } else {
        setHeldResume(resumable.runId);
        setError(warning);
      }
      if (cause instanceof UnconfirmedStart && cause.late)
        void cause.late.then(accepted, rejected);
      else resumeAttempt.current = undefined;
    };
    try {
      await attempt.result;
      accepted();
    } catch (cause) {
      rejected(cause);
    } finally {
      if (isCurrentTranscript(target.id)) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  }
  const submitPanelDraft = useStableEvent(async () => {
    if (conversationPending || (paneVisible && !paneVisible()))
      throw new Error(t("conversation.refreshFailed"));
    if (
      pendingRef.current ||
      (workbenchView && !activeComposerDraft && (running || workbenchBusy)) ||
      (activeComposerDraft && composerDraftStartBlocked(activeComposerDraft)) ||
      ((activeComposerDraft || !running) &&
        !modelAvailable(profiles, selection)) ||
      (!input.trim() && !attachments.length && !references.length && !skill)
    )
      throw new Error("Composer unavailable");
    await send(undefined, "after-turn", undefined, true);
  });
  useEffect(
    () =>
      registerComposerSubmit(
        projectId,
        conversation?.id ?? "",
        submitPanelDraft,
      ),
    [projectId, conversation?.id, submitPanelDraft, drafts],
  );
  const liveMetrics = useMemo(
    () =>
      stream.metrics ??
      (running
        ? {
            model: selection.model,
            durationMs: 0,
            thinkingDurationMs: 0,
            thinkingTokens: 0,
            thinkingTokensEstimated: true,
            usage: { inputTokens: 0, outputTokens: 0 },
            usageSource: "estimate" as const,
          }
        : undefined),
    [stream.metrics, running, selection.model],
  );
  const handleQuote = useStableEvent<
    NonNullable<React.ComponentProps<typeof ConversationMessages>["onQuote"]>
  >((message, mode = "quote") => {
    const resendLast = (message: ChatMessage) => {
      const lastUser = conversation?.messages.findLast(
        (item) => item.role === "user" && !item.delegationReport,
      );
      if (
        !conversation ||
        running ||
        pendingRef.current ||
        lastUser?.id !== message.id
      )
        return Promise.reject(new MessageChangeError("conversation.editLastOnly"));
      if (!modelAvailable(profiles, selection))
        return Promise.reject(new MessageChangeError("queue.chooseModel"));
      pendingRef.current = true;
      setPending(true);
      return (async () => {
        const preview = await services.conversations.previewMessageDeletion(
          conversation.id,
          domainProjectId(projectId),
          message.id,
        );
        const change = await services.conversations.deleteMessageTurn(
          conversation.id,
          domainProjectId(projectId),
          message.id,
          preview.revision,
          {
            content: message.content,
            attachmentIds: message.attachments?.map((item) => item.id) ?? [],
            ...(!statusRemoteWorkspace && selectedProfile?.connection?.kind === "agent"
              ? { cliProfileId: selectedProfile.connection.instanceId }
              : {}),
          },
        );
        if (change?.blocked)
          throw new MessageChangeError(
            change.blocked === "linked" ? "conversation.editLinked" : "conversation.editUnavailable",
          );
        // Inline edits and regenerations must leave an unrelated composer draft
        // alone. Recover this input only if launching the replacement failed.
        try {
          await onRefresh();
          await startWorkbenchConversation(
            message.content,
            selection,
            message.attachments?.map((item) => item.id) ?? [],
            message.turnAgent?.reference,
          );
        } catch (cause) {
          restore({ input: message.content, attachments: message.attachments ?? [] });
          throw cause;
        }
      })()
        .catch((cause) => {
          if (!(cause instanceof MessageChangeError))
            reportOperationError(cause, domainProjectId(projectId));
          throw cause;
        })
        .finally(() => {
          pendingRef.current = false;
          setPending(false);
        });
    };
    if (mode === "regenerate") {
      const history = conversation?.messages ?? [];
      const index = history.findIndex((item) => item.id === message.id);
      const user =
        index < 0
          ? undefined
          : history
              .slice(0, index)
              .reverse()
              .find((item) => item.role === "user" && !item.delegationReport);
      if (!user) {
        setError(t("conversation.regenerateUnavailable"));
        return;
      }
      const latestUser = history.findLast(
        (item) => item.role === "user" && !item.delegationReport,
      );
      if (latestUser?.id === user.id)
        return resendLast({ ...user, content: displayMessageContent(user) });
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPending(true);
      return onBranch(
        user.id,
        selection,
        displayMessageContent(user),
        modelAvailable(profiles, selection),
      )
        .catch((cause) => {
          setError(String(cause));
          throw cause;
        })
        .finally(() => {
          pendingRef.current = false;
          setPending(false);
        });
    }
    if (mode === "edit") return resendLast(message);
    if (mode === "branch") {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPending(true);
      return onBranch(message.id, selection)
        .catch((cause) => {
          setError(String(cause));
          throw cause;
        })
        .finally(() => {
          pendingRef.current = false;
          setPending(false);
        });
    }
    if (mode === "restore") {
      restore({
        input: displayMessageContent(message),
        attachments: message.attachments ?? [],
      });
    } else
      restore({
        input:
          displayMessageContent(message)
            .split(/\r?\n/)
            .map((line) => `> ${line}`)
            .join("\n") + (input ? "" : "\n\n"),
        attachments: [],
      });
    setComposerCollapsed(false);
    requestAnimationFrame(() =>
      composerRef.current?.querySelector<HTMLTextAreaElement>("textarea:not([data-editor-active=false] *)")?.focus(),
    );
  });
  const bookmark = useStableEvent(
    async (messageId: string, bookmarked: boolean) => {
      if (!conversation) return;
      await services.conversations.setBookmark(
        conversation.id,
        domainProjectId(projectId),
        messageId,
        bookmarked,
      );
      await onRefresh();
    },
  );
  const bookmarks = useMemo(
    () =>
      conversation
        ? { ids: conversation.bookmarkedMessageIds ?? [], set: bookmark }
        : undefined,
    [conversation?.id, conversation?.bookmarkedMessageIds, bookmark],
  );
  const deletion = useMemo(
    () =>
      conversation && !sidePanel && !conversation.delegationSource && !taskSource
        ? {
            sessionId: conversation.id,
            projectId,
            refresh: onRefresh,
            disabled: running || pending,
          }
        : undefined,
    [
      conversation?.id,
      conversation?.delegationSource,
      sidePanel,
      taskSource,
      projectId,
      onRefresh,
      running,
      pending,
    ],
  );
  const linkForMessage = useMemo(() => {
    if (!conversation || conversation.recordRevision === undefined ||
        conversation.sideConversation?.persistence === "temporary")
      return undefined;
    const sessionId = conversation.id;
    const ids = new Set(conversation.messages.map((message) => message.id));
    return (messageId: string) =>
      ids.has(messageId) ? conversationLink({ sessionId, messageId }) : undefined;
  }, [conversation?.id, conversation?.messages, conversation?.recordRevision, conversation?.sideConversation?.persistence]);
  const liveMessage = useMemo(
    () =>
      running || stream.content || stream.thinking
        ? {
            id: `stream:${stream.runId}:${stream.savedMessages?.filter((message) => message.role === "assistant").length ?? 0}`,
            ...(stream.runId ? { sourceRunId: stream.runId } : {}),
            ...(stream.messagePhase ? { phase: stream.messagePhase } : {}),
            role: "assistant" as const,
            content: stream.content,
            thinking: stream.thinking,
            toolCalls: stream.toolCalls,
            createdAt: "",
            ...(stream.metrics ? { metrics: stream.metrics } : {}),
          }
        : undefined,
    [
      running,
      stream.messagePhase,
      stream.content,
      stream.thinking,
      stream.toolCalls,
      stream.metrics,
      stream.runId,
      stream.savedMessages,
    ],
  );
  const nativeViewState = useMemo(
    () =>
      activeConversationView
        ? conversationViewState(
            conversation?.id ?? "",
            visibleMessages,
            running && stream.runId
              ? {
                  text: stream.content,
                  thinking: stream.thinking,
                  runId: stream.runId,
                }
              : undefined,
            conversation?.run,
            conversation ? conversationActor(conversation) : undefined,
          )
        : undefined,
    [
      activeConversationView,
      conversation?.id,
      conversation?.run,
      conversation?.delegateExecution,
      conversation?.delegationSource,
      visibleMessages,
      running,
      stream.runId,
      stream.content,
      stream.thinking,
    ],
  );
  const showWelcome = !optimisticMessages.length && !running && !pending;
  // Allocating an unsent session must not change the welcome-page controls.
  const showComposerContextBar =
    !workbenchView && showWelcome && !!projectSelector;
  const environmentSessionId =
    !conversationPending && !pending && !running && !activeComposerDraft
      ? conversation?.id
      : undefined;
  const modeSettingsProject = domainProjectId(projectId);
  const prepareEnvironmentSession =
    !conversation &&
    showComposerContextBar &&
    !conversationPending &&
    !activeComposerDraft &&
    modeSettingsProject
      ? onPrepareEnvironmentSession
      : undefined;
  const trackEnvironmentAction = (action: Promise<boolean>) => {
    environmentActions.add(action);
    void action.then(() => environmentActions.delete(action));
  };
  const canMentionAgent =
    !presentation.executor &&
    !workbenchView &&
    !activeComposerDraft &&
    !conversation?.executionBinding &&
    supportsConversationExecutor(selectedProfile, selection) && !!domainProjectId(projectId) &&
    !presentation.contextKey && !sidePanel && !running &&
    !conversation?.sideConversation && !conversation?.scheduledSource &&
    !conversation?.delegateExecution && !conversation?.delegationSource &&
    !conversation?.hidden && executionMode === "default";
  const listTurnAgents = useCallback(async (signal: AbortSignal) => {
    const catalog = await services.executors.list({
      projectId,
      ...(conversation?.id ? { sessionId: conversation.id } : {}),
      signal,
    });
    return catalog.items
      .filter((item) => item.kind === "agent")
      .map(({ reference, name }) => ({ reference, name }));
  }, [services, projectId, conversation?.id]);
  const centered =
    !sidePanel &&
    !activeConversationView &&
    showWelcome &&
    !stageActive &&
    !conversation?.toolExecution;
  const nativeEmpty =
    !!activeConversationView &&
    (workbenchView ? !workbenchHasContent && !pending : showWelcome);
  const previewSource = focusedNativeMessage || lastUserMessage?.id;
  const automaticContext =
    activeComposerDraft?.reference ??
    (workbenchView && conversation
      ? visibleFollowupContexts.find(
          (item) =>
            item.sessionId === conversation.id &&
            item.messageId === previewSource,
        )?.reference
      : undefined);
  const previewScope = automaticContext
    ? JSON.stringify([
        projectId,
        conversation?.id,
        automaticContext.providerId,
        automaticContext.resourceId,
      ])
    : "";
  const previewKey = automaticContext
    ? JSON.stringify([
        previewScope,
        i18n.language,
        input,
        references,
        automaticContext.revision,
        activeComposerDraft?.consumedReferences,
      ])
    : "";
  const previewResolver = useRef<() => Promise<string>>(async () => "");
  previewResolver.current = async () =>
    resolveReferences(
      input,
      workbenchContextReferences(
        references,
        automaticContext,
        activeComposerDraft?.consumedReferences,
      ),
    );
  useEffect(() => {
    if (!contextPreviewOpen || !previewKey) return;
    let current = true;
    setContextPreview({ key: previewKey, text: "", error: "", loading: true });
    void previewResolver
      .current()
      .then((text) => {
        if (current)
          setContextPreview({
            key: previewKey,
            text,
            error: "",
            loading: false,
          });
      })
      .catch((cause) => {
        if (current)
          setContextPreview({
            key: previewKey,
            text: "",
            error: String(cause),
            loading: false,
          });
      });
    return () => {
      current = false;
    };
  }, [contextPreviewOpen, previewKey]);
  useEffect(() => setContextPreviewOpen(false), [previewScope]);
  const headerProject =
    centered && showComposerContextBar && !!renderConversationTabs && !activeMainPanel && !immersive;
  const usePaneActions = Boolean(
    renderConversationTabs && (conversation || activeMainPanel) && !sidePanel && !workbenchView && !stageMode,
  );
  const placePaneActions = (actions: React.ReactNode) =>
    !usePaneActions ? actions : activeMainPanel ? paneActionTarget && createPortal(actions,paneActionTarget) : <CapsuleGroup className="conversation-inline-actions" aria-label={t("conversation.tabs.quickActions")}>{actions}</CapsuleGroup>;
  const findBar = findOpen && (
    <ConversationFindBar
      messages={visibleMessages}
      running={running}
      liveMessage={liveMessage}
      liveResults={stream.toolResults}
      input={findInput}
      onMatch={setFindMatch}
      onClose={closeFind}
    />
  );
  const conversationViewSwitch =
    !workbenchView && conversationViews.length > 0 ? (
      <div
        role="group"
        aria-label={
          i18n.language.startsWith("zh") ? "会话视图" : "Conversation view"
        }
      >
        <ChatToolbarButton
          aria-pressed={!activeConversationView}
          onClick={() => setConversationViewId("")}
        >
          <MessagesSquare size={16} />
          {i18n.language.startsWith("zh") ? "对话" : "Chat"}
        </ChatToolbarButton>
        {conversationViews.map((item) => (
          <ChatToolbarButton
            key={item.id}
            aria-pressed={activeConversationView?.id === item.id}
            onClick={() => setConversationViewId(item.id)}
          >
            <GitBranch size={16} />
            {localizeMetadata(item.conversationView!, i18n.language).title}
          </ChatToolbarButton>
        ))}
      </div>
    ) : null;
  // A saved selection still loading is not a new conversation.
  if (conversationPending && !conversation && !workbenchView)
    return (
      <section className="workspace conversation-restoring" aria-busy="true">
        <ChatTopbar className="topbar" title="" />
        <div className="conversation-restoring-state" role="status">
          {t("conversation.restoring")}
        </div>
      </section>
    );
  // Native task chat bypasses the owning workbench's conversation surface.
  if (taskSource && taskWorkbench && conversation && !taskTranscript)
    return (
      <section className="workspace task-conversation-workspace">
        <ChatTopbar
          className="topbar"
          title={conversation.title}
          titleAccessory={sourceBadge}
          actions={
            <ChatToolbarButton onClick={() => setTaskTranscript(true)}>
              <FileText size={16} />
              {i18n.language.startsWith("zh")
                ? "执行记录"
                : "Execution records"}
            </ChatToolbarButton>
          }
        />
        <div className="task-conversation-surface">
          <HostPanelRenderer
            owner={taskWorkbench.owner}
            request={{
              id: taskWorkbench.id,
              sessionId: conversation.id,
              resource: taskSource.taskId,
              locale: i18n.language,
            }}
          />
        </div>
        <ToolApprovals
          sessionId={conversation.id}
          onPendingChange={scrollToPending}
        />
      </section>
    );
  const workspace = (
    <section
      ref={detailLayout.ref}
      onKeyDown={(event) => {
        const target = event.target;
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.shiftKey ||
          !(event.ctrlKey || event.metaKey) ||
          event.key.toLowerCase() !== "f" ||
          !canFind ||
          !(target instanceof Element) ||
          target.closest(".workspace") !== event.currentTarget ||
          target.closest('[role="dialog"], [role="menu"]')
        )
          return;
        event.preventDefault();
        showFind();
      }}
      aria-busy={conversationPending || undefined}
      data-native-detail-narrow={
        workbenchView ? detailLayout.narrow : undefined
      }
      data-panel-resizing={detailLayout.resizing || undefined}
      onDragOverCapture={(event) => {
        if (!sidePanel && domainProjectId(projectId) && event.dataTransfer.types.includes(AGENT_SESSION_HISTORY_DRAG_TYPE)) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
          return;
        }
        if (
          nativeEmpty &&
          workbenchView?.conversationView?.materialDropAction &&
          event.dataTransfer.types.includes("Files")
        ) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDropCapture={(event) => {
        const historyKey = event.dataTransfer.getData(AGENT_SESSION_HISTORY_DRAG_TYPE);
        if (!sidePanel && domainProjectId(projectId) && /^[0-9a-f]{64}$/.test(historyKey)) {
          event.preventDefault();
          event.stopPropagation();
          void platform.ui.uiRequest(domainUiRequest({
            id: AGENT_SESSION_HISTORY_PANEL,
            sessionId: workspaceSessionId ?? "",
            projectId,
            action: { id: "session-action", value: JSON.stringify({ key: historyKey, action: "resume" }) },
            locale: i18n.language,
          })).then((view) => {
            const effect = view.data as { effect?: { conversationId?: import("@yomni/contracts").SessionId } } | undefined;
            if (!effect?.effect?.conversationId) throw new Error("The original session could not be opened.");
            return onOpenConversation(effect.effect.conversationId);
          }).catch(reportHistoryResumeError);
          return;
        }
        if (
          !nativeEmpty ||
          !workbenchView?.conversationView?.materialDropAction ||
          !event.dataTransfer.files.length
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (importingMaterials.current) return;
        const files = Array.from(event.dataTransfer.files),
          id = workbenchView.id;
        importingMaterials.current = true;
        setMaterialImporting(true);
        setError("");
        void Promise.all(
          files.map(async (file) => ({
            name: file.name,
            bytes: new Uint8Array(await file.arrayBuffer()),
          })),
        )
          .then((files) =>
            applicationPlatform().surfaces.importMaterials({
              id,
              projectId,
              locale: i18n.language,
              files,
            }),
          )
          .catch((cause) => setError(String(cause)))
          .finally(() => {
            importingMaterials.current = false;
            setMaterialImporting(false);
          });
      }}
      data-side-conversation={sidePanel ? conversation?.id : undefined}
      data-main-panel-active={!!activeMainPanel || undefined}
      data-decision-workspace=""
      className={`workspace${sidePanel ? " side-conversation-workspace" : ""}${presentation.className ? ` ${presentation.className}` : ""}${activeConversationView ? " native-conversation-view" : ""}${workbenchView ? " native-workbench" : ""}${canvasOnly ? " canvas-only-workbench" : ""}${workbenchView?.conversationView?.nativeComposer ? " native-composer-workbench" : ""}${workbenchView && detailOpen && !canvasOnly ? " native-detail-open" : ""}${nativeEmpty ? " native-conversation-empty" : ""}${centered ? " new-conversation" : ""}${immersive ? " immersive-stage" : ""}${stageModal && immersive ? " stage-modal-open" : ""}`}
      style={
        {
          "--native-detail-width": `${detailLayout.width}px`,
          "--stage-composer-width": `${stageDescriptor?.stage?.composerLayout?.width ?? 800}px`,
          "--stage-composer-compact-bottom": `${stageDescriptor?.stage?.composerLayout?.compactBottom ?? 18}px`,
          ...Object.fromEntries(
            Object.entries(stageDescriptor?.stage?.composerTheme ?? {}).flatMap(
              ([mode, values]) =>
                Object.entries(values).map(([name, value]) => [
                  `--stage-${name}-${mode}`,
                  value,
                ]),
            ),
          ),
        } as React.CSSProperties
      }
    >
      <PluginOverlaySlot />
      {centered && <ConversationBackgroundMenu />}
      {!sidePanel && <ChatTopbar
        className={renderConversationTabs ? "topbar conversation-tab-topbar" : "topbar"}
        titleContent={renderConversationTabs && <>
          {headerProject ? (
            <div className="conversation-picker-crumb">
              {projectSelector?.("composer")}
              {!conversation && <strong>{t("conversation.new")}</strong>}
            </div>
          ) : projectName && !activeMainPanel && !workbenchView && <span className="conversation-project-crumb">{projectMark ?? <Folder size={14}/>}<span>{projectName}</span></span>}
          {renderConversationTabs(pending, selection, Boolean(
          conversation?.messages.some(({ role }) => role === "assistant") && !running,
        ), surfaceActionTarget)}</>}
        titleIcon={
          presentation.icon && !workbenchView ? (
            presentation.icon
          ) : conversation && !!conversation.projectId && !workbenchView ? (
            <Tooltip content={projectName ?? projectId}>
              <span
                className="conversation-project-icon"
                aria-label={projectName ?? projectId}
              >
                <Folder size={15} />
              </span>
            </Tooltip>
          ) : undefined
        }
        title={
          workbenchView?.workbench
            ? localizeMetadata(workbenchView.workbench, i18n.language).title
            : (presentation.title ??
              conversation?.title ??
              t("conversation.new"))
        }
        titleAccessory={activeMainPanel ? null :
          <>
            {sourceBadge}
            {conversation?.delegationSource && (
              <button
                type="button"
                className="scheduled-conversation-badge"
                onClick={() =>
                  void onOpenConversation(
                    conversation.delegationSource!.parentSessionId,
                  ).catch((cause) => setError(String(cause)))
                }
              >
                <GitBranch size={12} />
                {t("conversation.parentConversation")}
              </button>
            )}
            {conversation?.branchedFrom && (
              <button
                type="button"
                className="scheduled-conversation-badge"
                onClick={() => {
                  void onOpenBranchSource(conversation.branchedFrom!).catch(
                    (cause) => setError(String(cause)),
                  );
                }}
              >
                <GitBranch size={12} />
                {t("conversation.branchSource")}
              </button>
            )}
          </>
        }
        actions={placePaneActions(<>
          {headerProject && <ComposerEnvironment projectId={domainProjectId(projectId) ?? ""} disabled={running || pending} />}
          {activeMainPanel ? (
          <>
            {activeMainTab && !activeMainTab.mainOnly && <Tooltip content={t("conversation.tabs.returnPanel")}>
              <PanelDockAction
                aria-label={t("conversation.tabs.returnPanel")}
                onClick={() => panels.returnMainPanel(activeMainPanel)}
              >
                <PanelRightClose size={16} />
              </PanelDockAction>
            </Tooltip>}
          </>
        ) :
          <>
            {!workbenchView && !activeComposerDraft && !sidePanel &&
              (conversation || (onPrepareEnvironmentSession && modeSettingsProject)) && (
              <WorkModePicker value={conversation?.workMode ?? "coding"}
                disabled={changingMode || pending || running || conversationPending}
                onChange={changeWorkMode} />
            )}
            {!workbenchView && presentation.headerActions}
            {sideParent && <SideConversationMenu key={sideParent.id} parent={sideParent} launcher={sideChat} />}
            {conversationViewSwitch}
            {canFind && (
              <CapsuleButton
                title={t("conversation.findInChat")}
                aria-expanded={findOpen}
                aria-keyshortcuts="Control+F Meta+F"
                onClick={showFind}
              >
                <Search size={15} />
              </CapsuleButton>
            )}
            {canFind && conversation?.recordRevision !== undefined && (
                <ConversationQuestionSearch
                  key={`${conversation.projectId ?? ""}:${conversation.id}`}
                  sessionId={conversation.id}
                  projectId={conversation.projectId}
                  onOpenMessage={(messageId) =>
                    onOpenConversation(conversation.id, messageId)
                  }
                />
              )}
            {workbenchView?.conversationView?.sessionMountAction &&
              modelKey &&
              workbenchBinding && (
                <WorkbenchSessionPicker
                  key={`sessions:${modelKey}`}
                  projectId={projectId}
                  contributionId={workbenchView.id}
                  workspaceKey={workbenchBinding.workspaceKey}
                  actionId={workbenchView.conversationView.sessionMountAction}
                  disabled={running || workbenchBusy || pending}
                  onMounted={(view) =>
                    setWorkbenchHasContent(
                      view.conversationView?.hasContent ?? true,
                    )
                  }
                />
              )}
            {workbenchView && (
              <WorkbenchExecutionSettings
                key={
                  executionDraftKey ??
                  modelKey ??
                  `${projectId}:${workbenchView.id}`
                }
                draft={!!executionDraftKey}
                projectId={projectId}
                sessionId={activeComposerDraft ? undefined : conversation?.id}
                profiles={profiles}
                selection={nextModel}
                overridden={!!draftExecution || !!workbenchModel}
                available={!!modelKey}
                nextTurn={running && !activeComposerDraft && !conversationModelLocked(conversation)}
                disabled={
                  !modelKey ||
                  (!activeComposerDraft && (conversationPending || (workbenchBusy && !running) || (running && conversationModelLocked(conversation)))) ||
                  pending
                }
                modelFailure={workbenchModelFailure}
                {...(!activeComposerDraft && roleExecution
                  ? {
                      currentRole: {
                        name:
                          conversationActor(conversation!)?.name ??
                          (i18n.language.startsWith("zh")
                            ? "角色任务"
                            : "Role task"),
                        selection: roleExecution.selection,
                      },
                    }
                  : {})}
                {...(visibleWorkspace ? { workspace: visibleWorkspace } : {})}
                workspaceFailure={workspaceFailure}
                onChange={changeSelection}
                onSettings={onOpenSettings}
                onReset={() => {
                  if (!modelKey) return;
                  try {
                    if (executionDraftKey) {
                      if (
                        !updateComposerDraft(executionDraftKey, {
                          execution: {
                            selection: workbenchModel ?? selectedModel,
                          },
                        })
                      )
                        throw new Error("Draft configuration unavailable");
                    } else writeWorkbenchModel(modelKey);
                    setWorkbenchModelFailure("");
                    refreshWorkbenchModel((value) => value + 1);
                  } catch (cause) {
                    setWorkbenchModelFailure(String(cause));
                    setError(String(cause));
                  }
                }}
              />
            )}
            {workbenchView && !nativeEmpty && (
              <ChatToolbarButton
                title={
                  i18n.language.startsWith("zh")
                    ? "独立新问题"
                    : "New independent question"
                }
                aria-label={
                  i18n.language.startsWith("zh")
                    ? "独立新问题"
                    : "New independent question"
                }
                disabled={running || workbenchBusy || pending}
                onClick={() => {
                  pendingFocus.current = undefined;
                  setFocusedNativeMessage("");
                  onNewConversation();
                  setDetailOpen(true);
                  requestAnimationFrame(() =>
                    composerRef.current
                      ?.querySelector<HTMLTextAreaElement>("textarea:not([data-editor-active=false] *)")
                      ?.focus(),
                  );
                }}
              >
                <Plus size={16} />
              </ChatToolbarButton>
            )}
            {workbenchView && !nativeEmpty && (
              <ChatToolbarButton
                title={
                  i18n.language.startsWith("zh") ? "会话记录" : "Conversation"
                }
                aria-label={
                  i18n.language.startsWith("zh") ? "会话记录" : "Conversation"
                }
                aria-pressed={detailOpen}
                onClick={() => setDetailOpen((value) => !value)}
              >
                <MessagesSquare size={16} />
                <span className="native-record-label">
                  {i18n.language.startsWith("zh") ? "会话记录" : "Conversation"}
                </span>
              </ChatToolbarButton>
            )}
            {taskSource && taskWorkbench && (
              <ChatToolbarButton onClick={() => setTaskTranscript(false)}>
                <MessagesSquare size={16} />
                {i18n.language.startsWith("zh")
                  ? "任务对话"
                  : "Task conversation"}
              </ChatToolbarButton>
            )}
            {presentation.showHeaderContributions !== false && (
              <PluginHeaderSlot workMode={conversation?.workMode} />
            )}
            {stageDescriptor?.stage && (
              <ChatToolbarButton
                className="stage-toggle"
                aria-pressed={stageActive}
                title={
                  stageMode
                    ? i18n.language.startsWith("zh")
                      ? "切换到标准对话"
                      : "Switch to standard chat"
                    : localizeMetadata(stageDescriptor.stage, i18n.language)
                        .title
                }
                onClick={toggleStage}
              >
                {stageMode ? (
                  <MessagesSquare size={16} />
                ) : stageDescriptor.stage.image ? (
                  <img
                    src={stageDescriptor.stage.image}
                    width={21}
                    height={21}
                    alt=""
                  />
                ) : (
                  <Sparkles size={16} />
                )}
                <span>
                  {stageMode
                    ? i18n.language.startsWith("zh")
                      ? "标准对话"
                      : "Standard"
                    : localizeMetadata(stageDescriptor.stage, i18n.language)
                        .title}
                </span>
              </ChatToolbarButton>
            )}
          </>
          }
          {renderConversationTabs && (
            <span style={{ display: "contents" }} ref={attachSurfaceAction} />
          )}
          {!panels.rightVisible && <PanelLayoutControls />}
        </>)}
      />}
      {usePaneActions && activeMainPanel && <div className="conversation-pane-actions" ref={setPaneActionTarget} />}
      {activeMainPanel && <MainPanelContent labelledBy={`main-tool-tab-${activeMainPanel}`} />}
      {usePaneActions ? findBar && <div className="conversation-pane-overlay">{findBar}</div> : findBar}
      {embedded && stageDescriptor && (
        <aside
          ref={stageHome}
          className="embedded-stage-region"
          style={{ display: immersive ? undefined : "none" }}
          aria-label={
            localizeMetadata(stageDescriptor.stage!, i18n.language).title
          }
        >
          {createPortal(
            <ConversationStage
              descriptor={stageDescriptor}
              sessionId={conversation?.id ?? ""}
              contextId={`${conversation?.id ?? "draft"}:${draftGeneration}`}
              placement={stagePlacement}
              composerHeight={immersive ? composerHeight : 0}
              onPlacement={setPlacement}
              onModal={setStageModal}
              messages={visibleMessages}
              goal={conversation?.goal}
              live={liveMessage}
              stream={stream}
              interruption={currentInterruption}
              waiting={!!interactions.length}
              error={displayedRunError}
            />,
            stageElement,
          )}
        </aside>
      )}
      {materialImporting && (
        <div className="native-material-import-status" role="status">
          {i18n.language.startsWith("zh")
            ? "正在导入材料…"
            : "Importing materials…"}
        </div>
      )}
      {activeConversationView && nativeViewState && (
        <div className="native-conversation-graph">
          <HostPanelRenderer
            owner={activeConversationView.owner}
            conversation={nativeViewState}
            request={{
              id: activeConversationView.id,
              projectId,
              sessionId: activeConversationView.conversationView?.nativeRequests
                ? ""
                : (conversation?.id ?? ""),
              locale: i18n.language,
            }}
          />
        </div>
      )}
      <div
        className={
          workbenchView ? "native-detail-shell" : "native-records-inline"
        }
        hidden={!!workbenchView && (!detailOpen || canvasOnly)}
      >
        {workbenchView && detailOpen && detailLayout.resizeHandle}
        {workbenchView && (
          <header className="native-detail-header">
            <strong>{conversation?.title ?? t("conversation.new")}</strong>
            {focusedNativeMessage && (
              <ChatToolbarButton
                aria-pressed={detailFullConversation}
                aria-label={
                  i18n.language.startsWith("zh")
                    ? "切换完整会话"
                    : "Toggle full conversation"
                }
                onClick={() => setDetailFullConversation((value) => !value)}
              >
                <MessagesSquare size={16} />
                <span>
                  {i18n.language.startsWith("zh")
                    ? detailFullConversation
                      ? "当前轮次"
                      : "完整会话"
                    : detailFullConversation
                      ? "This turn"
                      : "Full conversation"}
                </span>
              </ChatToolbarButton>
            )}
            <ChatToolbarButton
              aria-label={
                i18n.language.startsWith("zh")
                  ? "关闭会话详情"
                  : "Close conversation details"
              }
              onClick={() => setDetailOpen(false)}
            >
              <X size={16} />
            </ChatToolbarButton>
          </header>
        )}
        <RetainedTranscript
          scope={JSON.stringify([accountKey, projectId, draftGeneration])}
          sessionId={
            !paneVisible && !sidePanel && !activeConversationView && !workbenchView &&
            !stageActive && !immersive && !centered ? conversation?.id : undefined
          }
          viewport={messagesRef}
          hasMessages={optimisticMessages.length > 0}
          terminalOutputs={terminalOutputs}
          liveCalls={stream.toolCalls}
        >
        <MessageScroller
          transcriptId={conversation?.id}
          className="conversation-scroller"
          navigation={!stageActive && !immersive ? "rail" : undefined}
          navigationActions={changeActions}
          followOutput={false}
          isFollowingOutput={isFollowingOutput}
          busy={running}
          data-prepare-follow-latest={paneVisible && !readingPosition ? "" : undefined}
          onFollowChange={(following) => {
            if (paneVisible && !paneVisible()) return;
            readingHistory.current = !following;
            stickToBottom.current = following;
          }}
          viewportClassName={
            immersive || (stageActive && !embedded)
              ? "messages stage-mode"
              : "messages"
          }
          viewportRef={messagesRef}
          viewportWidthScope={
            !workbenchView && !immersive && !stageActive && !centered
              ? ".workspace"
              : undefined
          }
          viewportProps={{
            onClickCapture: (event) => {
              if (
                (event.target as Element).closest(
                  "summary, .yomni-agent-reasoning > button, .yomni-agent-activity-toggle, [data-activity-review], .yomni-tool-execution-summary",
                )
              )
                readingHistory.current = true;
            },
            onWheel: (event) => {
              const el = messagesRef.current;
              if (event.deltaY < 0) readingHistory.current = true;
              else if (
                el &&
                el.scrollHeight - el.scrollTop - el.clientHeight < 80
              )
                readingHistory.current = false;
            },
            onScroll: (event) => {
              const element = event.currentTarget;
              if (element === messagesRef.current && (!paneVisible || paneVisible())) {
                stickToBottom.current =
                  isFollowingOutput(element) ||
                  element.scrollHeight -
                    element.scrollTop -
                    element.clientHeight <
                  80;
                if (readingScope)
                  rememberConversationReadingPosition(
                    readingScope,
                    element,
                    stickToBottom.current,
                  );
              }
            },
          }}
        >
          {stageActive && !embedded && stageDescriptor?.stage ? (
            <ConversationStage
              key={`${conversation?.id ?? "draft"}:${stageDescriptor.id}`}
              descriptor={stageDescriptor}
              sessionId={conversation?.id ?? ""}
              messages={visibleMessages}
              goal={conversation?.goal}
              live={liveMessage}
              stream={stream}
              interruption={currentInterruption}
              waiting={!!interactions.length}
              error={displayedRunError}
              contextId={conversation?.id ?? "draft"}
              placement="immersive"
              composerHeight={0}
              onPlacement={setPlacement}
              onModal={setStageModal}
            />
          ) : !immersive ? (
            <div style={{ display: "contents" }}>
              <ChatMessageList className="standard-conversation">
                {conversation &&
                  (!workbenchView ||
                    detailFullConversation ||
                    !focusedNativeMessage) && (
                    <MessageBookmarkList
                      conversation={conversation}
                      onJump={(id) => {
                        const target = Array.from(
                          messagesRef.current?.querySelectorAll<HTMLElement>(
                            "[data-message-id]",
                          ) ?? [],
                        ).find((element) => element.dataset.messageId === id);
                        if (!target) {
                          setError(t("conversation.bookmarkUnavailable"));
                          return;
                        }
                        readingHistory.current = true;
                        stickToBottom.current = false;
                        target.scrollIntoView({ block: "center" });
                        target.focus({ preventScroll: true });
                      }}
                    />
                  )}
                {!sidePanel && !centered && showWelcome && (
                  <ConversationWelcome
                    className="empty-state"
                    icon={presentation.welcomeIcon}
                    brand={
                      presentation.welcomeIcon == null ? <AppMark /> : undefined
                    }
                    title={
                      presentation.welcomeTitle === null
                        ? undefined
                        : (presentation.welcomeTitle ??
                          presentation.title ??
                          t("conversation.emptyTitle"))
                    }
                    projectId={projectId}
                    sessionId={conversation?.id}
                    draftGeneration={draftGeneration}
                    projectSelector={projectSelector}
                    actions={presentation.welcomeActions}
                    contributionsEnabled={
                      presentation.showWelcomeContributions ?? true
                    }
                  />
                )}
                {sidePanel && showWelcome && (
                  <div className="side-conversation-empty">{t("sideChat.empty")}</div>
                )}
                {conversation?.sideConversation?.selectedText && (
                  <blockquote className="side-conversation-selection">{conversation.sideConversation.selectedText}</blockquote>
                )}
                {sideParent && <SideChatSelection viewport={messagesRef} open={sideChat.open} />}
                <MessageFollowUp.Provider
                  value={
                    workbenchView ||
                    taskSource ||
                    conversation?.delegationSource
                      ? undefined
                      : async (prompt) => {
                          if (
                            pendingRef.current ||
                            !conversation ||
                            !modelAvailable(profiles, selection)
                          )
                            throw new Error(
                              "Conversation is unavailable or already sending",
                            );
                          await send(prompt, "after-turn", undefined, true);
                        }
                  }
                >
                  <TranscriptReveal.Provider value={onTranscriptPendingChange}>
                  <MessageLinkContext.Provider value={linkForMessage}>
                  <ConversationMessages
                    workMode={conversation?.workMode}
                    sessionId={conversation?.id}
                    disclosureScope={readingScope}
                    identity={conversationAgentIdentity(
                      conversation,
                      i18n.language.startsWith("zh"),
                    )}
                    goal={conversation?.goal}
                    deletion={deletion}
                    bookmarks={bookmarks}
                    onQuote={
                      sidePanel || conversation?.delegationSource ||
                      taskSource ||
                      (workbenchView && (running || workbenchBusy))
                        ? undefined
                        : handleQuote
                    }
                    sourceMessageId={
                      focusedNativeMessage ||
                      (!sourceOutputMatch && sourceTarget?.sessionId === conversation?.id
                        ? sourceTarget?.messageId
                        : undefined)
                    }
                    readingMessageId={
                      activeFindMatch?.messageId ?? sourceOutputMatch?.messageId ?? readingPosition?.messageId
                    }
                    activityFindMatch={
                      activeFindMatch?.part ? activeFindMatch : sourceOutputMatch
                    }
                    runMetrics={
                      scopedDetail && !scopedDetail.latest
                        ? undefined
                        : running
                          ? stream.metrics
                          : conversation?.run?.metrics
                    }
                    interruption={
                      !scopedDetail || scopedDetail.latest ? currentInterruption : undefined
                    }
                    failed={
                      (!scopedDetail || scopedDetail.latest) &&
                      conversation?.run?.status === "failed"
                    }
                    messages={scopedDetail?.messages ?? optimisticMessages}
                    running={detailRunning}
                    liveResults={stream.toolResults}
                    liveActivity={!scopedDetail || scopedDetail.latest ? stream.activityMessages : undefined}
                    compaction={stream.compaction}
                    live={
                      scopedDetail && !scopedDetail.latest
                        ? undefined
                        : liveMessage
                    }
                  />
                  </MessageLinkContext.Provider>
                  </TranscriptReveal.Provider>
                </MessageFollowUp.Provider>
                <ToolApprovals
                  {...(conversation ? { sessionId: conversation.id } : {})}
                  onPendingChange={onTranscriptPendingChange}
                />
                {detailRunning && stream.toolProgress.size > 0 && (
                  <p className="waiting" role="status">
                    {[...stream.toolProgress.values()].at(-1)}
                  </p>
                )}
                {pendingMessages.unknown && (
                  <p role="status" className="run-error">{t("conversation.startUnconfirmed")}</p>
                )}
                {displayedRunError && (
                  <p role="alert" className="run-error">
                    {t("conversation.error")}：{displayedRunError}
                    {connectionError === "MODEL_CONNECTION_RETIRED" && (
                      <Button size="small" variant="quiet" onClick={() =>
                        composerRef.current?.querySelector<HTMLButtonElement>(".yomni-model-trigger:not([data-editor-active=false] *)")?.click()
                      }>
                        {t("conversation.changeRetiredModel")}
                      </Button>
                    )}
                  </p>
                )}
                {presentation.showMetrics !== false &&
                  cumulative &&
                  !running &&
                  !scopedDetail && (
                    <RunStatistics metrics={cumulative} cumulative />
                  )}
              </ChatMessageList>
            </div>
          ) : null}
          {immersive && !!interactions.length && (
            <div className="stage-interactions">
              <ToolTimeline
                sessionId={conversation?.id}
                calls={interactions}
                results={stream.toolResults}
                running
                initiallyExpanded
              />
            </div>
          )}
          {immersive && (
            <ToolApprovals
              {...(conversation ? { sessionId: conversation.id } : {})}
              onPendingChange={scrollToPending}
            />
          )}
        </MessageScroller>
        </RetainedTranscript>
        {workbenchView && (
          <footer className="native-detail-footer">
            <div
              className="native-detail-composer-host"
              ref={setDetailComposerHost}
            />
          </footer>
        )}
      </div>
      {taskSource && !activeComposerDraft ? (
        <div className="child-conversation-controls">
          <button
            type="button"
            onClick={() =>
              taskWorkbench
                ? setTaskTranscript(false)
                : onOpenScheduledTask(taskSource)
            }
          >
            {i18n.language.startsWith("zh")
              ? "返回任务问答"
              : "Return to task questions"}
          </button>
        </div>
      ) : conversation?.delegationSource && !activeComposerDraft ? (
        <div className="child-conversation-controls">
          <p>{t("conversation.childManaged")}</p>
          {running && stream.runId && (
            <button
              type="button"
              onClick={() =>
                void runApi
                  .cancel(stream.runId!)
                  .catch((cause) => setError(String(cause)))
              }
            >
              {t("conversation.stopChild")}
            </button>
          )}
        </div>
      ) : (
        <WorkbenchComposerPlacement
          enabled={!!workbenchView && !nativeEmpty}
          target={
            activeComposerDraft
              ? draftComposerHost?.surfaceId ===
                  activeComposerDraft.surfaceId &&
                draftComposerHost.draftId === activeComposerDraft.draftId &&
                draftComposerHost.revision === activeComposerDraft.revision
                ? draftComposerHost.element
                : null
              : detailComposerHost
          }
        >
          <ChatComposerDock
            className={`composer-with-accessory${reserveComposerSpace ? " conversation-composer-reserved" : ""}${immersive && composerCollapsed ? " composer-collapsed" : ""}${presentation.showMetrics !== false && !activeComposerDraft && running && liveMetrics ? " composer-run-panel-open" : ""}`}
            data-stage-themed={immersive && stageDescriptor?.stage?.composerTheme ? "" : undefined}
            ref={mountComposerDock}
          >
            {!activeComposerDraft && !immersive && !workbenchView && (
              <>
                <div className="yomni-decision-mount" data-project-access="" />
                <div data-decision-dock="" />
              </>
            )}
            {immersive && (
              <div className="stage-composer-handle">
                <Button size="small" variant="quiet"
                  type="button"
                  aria-expanded={!composerCollapsed}
                  onClick={() => setComposerCollapsed((value) => !value)}
                >
                  {i18n.language.startsWith("zh")
                    ? composerCollapsed
                      ? "展开输入"
                      : "收起输入"
                    : composerCollapsed
                      ? "Write a message"
                      : "Collapse input"}
                </Button>
                {composerCollapsed && running && (
                  <Button size="small" variant="quiet"
                    type="button"
                    onClick={() => {
                      if (stream.runId)
                        void runApi
                          .cancel(stream.runId)
                          .catch((cause) => setError(String(cause)));
                    }}
                  >
                    {i18n.language.startsWith("zh") ? "停止" : "Stop"}
                  </Button>
                )}
              </div>
            )}
            {conversation && !activeComposerDraft && (
              <QueuedInputs
                key={conversation.id}
                conversation={conversation}
                onRefresh={onRefresh}
                selection={selection}
                retryUnavailable={
                  !!conversation.branchedFrom &&
                  !conversation.pendingInputs?.[0]?.queueSelection &&
                  !modelAvailable(profiles, selection)
                }
                running={running}
                runId={stream.runId}
                steerAvailable={
                  profiles.find((profile) => profile.id === selection.profileId)
                    ?.connection?.kind !== "agent"
                }
                onRestoreQueue={restoreQueue}
                onRestore={(message) =>
                  restore({
                    input: message.content,
                    attachments: message.attachments ?? [],
                  })
                }
              />
            )}
            {(centered || nativeEmpty) && (
              <>
                <ConversationWelcome
                  className="empty-state"
                  icon={presentation.welcomeIcon}
                  brand={
                    presentation.welcomeIcon == null ? <AppMark /> : undefined
                  }
                  title={
                    presentation.welcomeTitle === null
                      ? undefined
                      : (presentation.welcomeTitle ??
                        presentation.title ??
                        t("conversation.emptyTitle"))
                  }
                  projectId={projectId}
                  sessionId={conversation?.id}
                  draftGeneration={draftGeneration}
                  actions={presentation.welcomeActions}
                  contributionsEnabled={
                    presentation.showWelcomeContributions ?? true
                  }
                />
              </>
            )}
            {!activeComposerDraft &&
              (!immersive || !composerCollapsed) &&
              composerEdge}
            {(showComposerContextBar || environmentSessionId) && (
              <div className="composer-project-bar">
                {showComposerContextBar && !headerProject && (
                  <div className="composer-project-bar-context">
                    {projectSelector?.("composer")}
                  </div>
                )}
                <div className="composer-project-bar-environment">
                  {(environmentSessionId || prepareEnvironmentSession) && (
                    <ComposerSessionEnvironment
                      key={`${projectId}:${environmentSessionId ?? draftGeneration}`}
                      projectId={projectId}
                      sessionId={environmentSessionId}
                      prepareSession={prepareEnvironmentSession}
                      onAction={trackEnvironmentAction}
                    />
                  )}
                  {showComposerContextBar && !headerProject && (
                    <ComposerEnvironment
                      projectId={domainProjectId(projectId) ?? ""}
                      disabled={running || pending}
                    />
                  )}
                </div>
              </div>
            )}
            {workbenchView &&
              !activeComposerDraft &&
              !nativeEmpty &&
              focusedNativeMessage && (
                <div className="native-follow-source">
                  <GitBranch size={14} />
                  <span>
                    {i18n.language.startsWith("zh")
                      ? "追问来源："
                      : "Follow-up from: "}
                    {focusedSourceMessage
                      ? displayMessageContent(focusedSourceMessage).slice(
                          0,
                          100,
                        )
                      : ""}
                  </span>
                  <ChatToolbarButton
                    aria-label={
                      i18n.language.startsWith("zh")
                        ? "清除追问来源"
                        : "Clear follow-up source"
                    }
                    disabled={running || workbenchBusy}
                    onClick={() => setFocusedNativeMessage("")}
                  >
                    <X size={14} />
                  </ChatToolbarButton>
                </div>
              )}
            {activeComposerDraft &&
              (error || composerDraftStartBlocked(activeComposerDraft)) && (
                <p role="alert" className="native-draft-error">
                  {error ||
                    (readComposerDraftReceipt(activeComposerDraft)
                      ? i18n.language.startsWith("zh")
                        ? "任务已启动，尚未绑定画布；请绑定已有会话，勿重复发送。"
                        : "Task started but is not bound to the canvas. Bind the existing conversation; do not resend."
                      : i18n.language.startsWith("zh")
                        ? "此草稿的启动结果尚未确认，请检查原生会话，勿重复发送。"
                        : "Draft startup is unconfirmed. Check native conversations; do not resend.")}
                </p>
              )}
            {activeComposerDraft &&
              composerDraftStartBlocked(activeComposerDraft) &&
              !readComposerDraftReceipt(activeComposerDraft) && (
                <ChatToolbarButton
                  title={
                    i18n.language.startsWith("zh")
                      ? "查询启动结果"
                      : "Check startup result"
                  }
                  aria-label={
                    i18n.language.startsWith("zh")
                      ? "查询启动结果"
                      : "Check startup result"
                  }
                  disabled={pending}
                  onClick={() => {
                    const draft = activeComposerDraft;
                    if (pendingRef.current) return;
                    pendingRef.current = true;
                    setPending(true);
                    setError("");
                    void applicationPlatform()
                      .surfaces.composerDraftReceipt(draft)
                      .then((record) => {
                        if (!record?.receipt)
                          throw new Error(
                            i18n.language.startsWith("zh")
                              ? "尚无已确认的启动回执，请检查原生会话，勿重复发送。"
                              : "No confirmed startup receipt. Check native conversations; do not resend.",
                          );
                        if (record.revision !== draft.revision)
                          throw new Error(
                            "Draft changed after startup; do not resend",
                          );
                        recordComposerDraftReceipt(draft, {
                          sessionId: record.receipt.sessionId,
                          runId: record.receipt.runId,
                        });
                      })
                      .catch((cause) =>
                        setError(
                          cause instanceof Error
                            ? cause.message
                            : String(cause),
                        ),
                      )
                      .finally(() => {
                        pendingRef.current = false;
                        setPending(false);
                      });
                  }}
                >
                  <Clock size={14} />
                  <span>
                    {i18n.language.startsWith("zh")
                      ? "查询启动结果"
                      : "Check startup result"}
                  </span>
                </ChatToolbarButton>
              )}
            {activeComposerDraft &&
              readComposerDraftReceipt(activeComposerDraft) && (
                <ChatToolbarButton
                  title={
                    i18n.language.startsWith("zh")
                      ? "绑定已启动会话"
                      : "Bind started conversation"
                  }
                  aria-label={
                    i18n.language.startsWith("zh")
                      ? "绑定已启动会话"
                      : "Bind started conversation"
                  }
                  disabled={pending}
                  onClick={() => {
                    const draft = activeComposerDraft;
                    const receipt = readComposerDraftReceipt(draft);
                    if (!receipt || pendingRef.current) return;
                    if (receipt.revision !== draft.revision) {
                      setError(
                        i18n.language.startsWith("zh")
                          ? "草稿来源已变化，不能绑定旧启动结果；请检查原生会话，勿重复发送。"
                          : "Draft sources changed; cannot bind the old startup. Check native conversations; do not resend.",
                      );
                      return;
                    }
                    pendingRef.current = true;
                    setPending(true);
                    setError("");
                    void applicationPlatform()
                      .surfaces.commitComposerDraft(draft, {
                        sessionId: receipt.sessionId,
                        runId: receipt.runId,
                      })
                      .then(() => {
                        setActiveComposerDraft((current) =>
                          current?.draftId === draft.draftId &&
                          current.surfaceId === draft.surfaceId
                            ? undefined
                            : current,
                        );
                      })
                      .catch((cause) =>
                        setError(
                          cause instanceof Error
                            ? cause.message
                            : String(cause),
                        ),
                      )
                      .finally(() => {
                        pendingRef.current = false;
                        setPending(false);
                      });
                  }}
                >
                  <GitBranch size={14} />
                  <span>
                    {i18n.language.startsWith("zh")
                      ? "绑定已启动会话"
                      : "Bind started conversation"}
                  </span>
                </ChatToolbarButton>
              )}
            {automaticContext && (
              <details
                key={previewScope}
                className="native-context-preview"
                onToggle={(event) =>
                  setContextPreviewOpen(event.currentTarget.open)
                }
              >
                <summary>
                  {i18n.language.startsWith("zh")
                    ? "本次问题与上下文"
                    : "Question and context"}
                </summary>
                {contextPreview?.key === previewKey &&
                  (contextPreview.loading ? (
                    <span role="status">
                      {t("conversation.contextSearching")}
                    </span>
                  ) : contextPreview.error ? (
                    <p role="alert">{contextPreview.error}</p>
                  ) : (
                    <pre>{contextPreview.text}</pre>
                  ))}
              </details>
            )}
            {!activeComposerDraft &&
              conversation?.goal &&
              conversation.goal.status !== "complete" && (
                <div className="composer-goal-status" role="status">
                  <Target size={15} aria-hidden="true" />
                  <span>
                    <strong>
                      {i18n.language.startsWith("zh")
                        ? conversation.goal.status === "active"
                          ? "进行中的目标"
                          : conversation.goal.status === "paused"
                            ? "已暂停的目标"
                            : "目标已达运行上限"
                        : conversation.goal.status === "active"
                          ? "Active goal"
                          : conversation.goal.status === "paused"
                            ? "Paused goal"
                            : "Goal limit reached"}
                    </strong>{" "}
                    {conversation.goal.objective}
                  </span>
                  <GoalElapsed
                    {...(conversation.goal.startedAt
                      ? { startedAt: conversation.goal.startedAt }
                      : {})}
                    language={i18n.language}
                  />
                  {conversation.goal.status === "active" && (
                    <button
                      type="button"
                      onClick={() =>
                        void conversationApi
                          .update(conversation.id, { goalAction: "pause" })
                          .then(onRefresh)
                          .catch((cause) => setError(String(cause)))
                      }
                    >
                      {i18n.language.startsWith("zh") ? "暂停" : "Pause"}
                    </button>
                  )}
                  {(conversation.goal.status === "paused" ||
                    conversation.goal.status === "budget-limited") && (
                    <button
                      type="button"
                      disabled={running || pending}
                      onClick={() =>
                        void (async () => {
                          if (pendingRef.current) return;
                          pendingRef.current = true;
                          setPending(true);
                          try {
                            await conversationApi.update(conversation.id, {
                              goalAction: "resume",
                            });
                            await runApi.start({
                              projectId,
                              sessionId: conversation.id,
                              content: `Continue pursuing this goal: ${conversation.goal!.objective}\n\nReview the work and evidence so far. Do the next useful step. Finish only when verified.`,
                              selection,
                              executionMode: "goal",
                              attachmentIds: [],
                            });
                          } catch (cause) {
                            setError(String(cause));
                          } finally {
                            pendingRef.current = false;
                            setPending(false);
                            await onRefresh().catch((cause) =>
                              setError(String(cause)),
                            );
                          }
                        })()
                      }
                    >
                      {i18n.language.startsWith("zh") ? "继续" : "Resume"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void conversationApi
                        .update(conversation.id, { goalAction: "clear" })
                        .then(onRefresh)
                        .catch((cause) => setError(String(cause)))
                    }
                  >
                    {i18n.language.startsWith("zh") ? "清除" : "Clear"}
                  </button>
                </div>
              )}
            <ChatComposer
              workMode={conversation?.workMode}
              projectTools={{
                enabled: !sidePanel && !workbenchView && !activeComposerDraft && !stageMode && !!onOpenConnectors,
                disabled: pending,
                connectors: services.connectors,
                projectId: domainProjectId(projectId),
                sessionId: workspaceSessionId,
                preferenceKey: composerShortcutKey(accountKey, projectId),
                manage: (page) => onOpenConnectors?.(page),
                references,
              }}
              preparationRef={composerPreparation}
              restored={{ sessionId: restoredSessionId, contribution: restoredComposer }}
              retainScopes={reserveComposerSpace && !sidePanel && !paneVisible}
              modeSettings={
                modeSettingsProject &&
                !activeComposerDraft &&
                (conversation || prepareEnvironmentSession)
                  ? {
                      projectId: modeSettingsProject,
                      sessionId: conversation?.id,
                      prepareSession: prepareEnvironmentSession,
                      onAction: trackEnvironmentAction,
                    }
                  : undefined
              }
              accountKey={accountKey}
              showPluginSurfaces={!sidePanel && !activeComposerDraft}
              showMetrics={presentation.showMetrics ?? true}
              autoFocus={
                sidePanel ? sidePanel.active : !conversation ||
                (sourceTarget?.sessionId !== conversation.id &&
                  attentionTarget?.sessionId !== conversation.id)
              }
              focusRequest={selectionGeneration}
              skill={skill}
              onSkill={setSkill}
              turnAgent={turnAgent}
              onTurnAgent={setTurnAgent}
              listTurnAgents={canMentionAgent ? listTurnAgents : undefined}
              references={references}
              onReferences={(values) => {
                void changeReferences(values);
              }}
              projectId={projectId}
              sessionId={activeComposerDraft ? undefined : conversation?.id}
              inputHistory={inputHistory}
              editorKey={
                activeComposerDraft?.draftId ??
                `${conversation?.id ?? "draft"}:${draftGeneration}`
              }
              attachments={attachments}
              onAttachments={setAttachments}
              onAttachmentError={setError}
              input={input}
              context={
                activeComposerDraft
                  ? undefined
                  : (stream.metrics?.context ?? cumulative?.context)
              }
              sessionMetrics={activeComposerDraft ? undefined : cumulative ?? undefined}
              liveMetrics={activeComposerDraft ? undefined : liveMetrics}
              liveStartedAt={stream.startedAt}
              runKey={
                activeComposerDraft ? undefined : (resumeAvailable ? resumable.runId : stream.runId ?? undefined)
              }
              runActivity={
                stream.toolCalls.some(
                  (call) => !stream.toolResults.has(call.id),
                )
                  ? "tool"
                  : stream.content || stream.thinking
                    ? "generating"
                    : "waiting"
              }
              runOutcome={activeComposerDraft ? undefined : stream.outcome}
              compacting={
                !activeComposerDraft &&
                running &&
                stream.compaction === "running"
              }
              onInput={setInput}
              selection={selection}
              launchApprovalMode={launchApprovalMode}
              onSelection={changeSelection}
              selectionLocked={
                !activeComposerDraft && (conversationPending || conversationModelLocked(conversation))
              }
              profiles={profiles}
              running={!activeComposerDraft && running}
              pending={
                conversationPending ||
                pending ||
                (!!workbenchView &&
                  !activeComposerDraft &&
                  (workbenchBusy || running)) ||
                (!!activeComposerDraft &&
                  composerDraftStartBlocked(activeComposerDraft))
              }
              waitForCompletion={!!workbenchView || conversationPending}
              onSettings={onOpenSettings}
              onSend={() => void send()}
              {...(resumeAvailable ? { onResume: () => void resumeInterruptedRun() } : {})}
              {...(canScheduleMessage ? { onScheduleMessage: scheduleMessage } : {})}
              {...(sideParent ? { onSideChat: (question: string, attachmentIds: readonly string[]) => sideChat.open({ question, attachmentIds }) } : {})}
              onCommandMessage={async (id) => {
                if (id !== conversation?.id)
                  await onOpenConversation(
                    id as import("@yomni/contracts").SessionId,
                  );
                await onRefresh();
              }}
              executionMode={executionMode}
              onExecutionMode={setExecutionMode}
              advancedModeAvailable={!sidePanel && advancedModeAvailable}
              onSteer={() => void send(undefined, "steer")}
              onEscape={() => {
                const current = sentDraft.current;
                if (current && !current.receipt && pendingRef.current &&
                    current.project === projectId && current.scope === draftScope &&
                    current.generation === draftGeneration &&
                    current.originSessionId === conversation?.id) {
                  if (current.preparation?.stop()) return true;
                  current.requested = true;
                  if (stream.runId)
                    void runApi.cancel(stream.runId).catch(() => setError(t("conversation.retractionFailed")));
                  return true;
                }
                if (!stream.runId) return false;
                stopFromComposer(stream.runId);
                return true;
              }}
              onCancel={() => {
                if (stream.runId)
                  void runApi
                    .cancel(stream.runId)
                    .catch((cause: unknown) => setError(String(cause)));
              }}
            />
            {centered && !nativeEmpty && !presentation.welcomeActions && !presentation.welcomeIcon && !activeComposerDraft && resumeList}
          </ChatComposerDock>
        </WorkbenchComposerPlacement>
      )}
    </section>
  );
  return (
    <ConversationTerminalOutputContext.Provider value={terminalOutputs}>
      <ToolApprovalScope sessionId={conversation?.id} liveCalls={stream.toolCalls}>
        {workspace}
      </ToolApprovalScope>
    </ConversationTerminalOutputContext.Provider>
  );
});

function WorkbenchComposerPlacement({
  enabled,
  target,
  children,
}: {
  enabled: boolean;
  target: HTMLElement | null;
  children: React.ReactNode;
}): React.ReactNode {
  const { t } = useTranslation();
  const composer = (
    <ActionBarLayoutProvider
      labels={{
        title: t("actionBar.editInput", "Edit input area"),
        resetGroup: t("actionBar.resetGroup", "Restore group defaults"),
        done: t("actionBar.done", "Done"),
      }}
    >
      {children}
    </ActionBarLayoutProvider>
  );
  return enabled ? (target ? createPortal(composer, target) : null) : composer;
}
