import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
} from "react";
import { AppMark } from "../../app/AppMark";
import { runApi } from "../../app/run-api";
import { resolveContextReferences } from "./resolve-context-references";
import { nativeDetailTurn } from "./native-detail-turn";
import {
  ChatComposerDock,
  ChatEmptyState,
  ChatMessageList,
  MessageScroller,
  ChatTopbar,
  ChatToolbarButton,
} from "@modera/ui";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type {
  Conversation,
  ModelProfile,
  ModelSelection,
} from "@modera/contracts";
import { localizeMetadata } from "@modera/contracts";
import { ChatComposer } from "./ChatComposer";
import { WorkbenchExecutionSettings } from "./WorkbenchExecutionSettings";
import { WorkbenchSessionPicker } from "./WorkbenchSessionPicker";
import { useWorkbenchDetailLayout } from "./useWorkbenchDetailLayout";
import { detailWidthKey } from "./workbench-detail-layout";
import { readWorkbenchModel, workbenchModelKey, writeWorkbenchModel } from "./workbench-model";
import { readWorkbenchRole, workbenchRoleKey, writeWorkbenchRole } from "./workbench-role";
import { QueuedInputs } from "./QueuedInputs";
import { useComposerDraft } from "./useComposerDraft";
import { modelAvailable } from "./model-availability";
import { conversationMetrics } from "./conversationMetrics";
import { RunStatistics } from "./RunStatistics";
import { emptyStream, type StreamState } from "./useRunStreams";
import { ToolApprovals } from "./ToolApprovals";
import { ConversationMessages } from "./ConversationMessages";
import { MessageBookmarkList } from "./MessageBookmarkList";
import { MessagesSquare, PanelRight, Sparkles, Clock, GitBranch, FileText, UserRound, Plus, X } from "lucide-react";
import { usePanels } from "../panels/PanelProvider";
import {
  PluginComposerSlot,
  PluginOverlaySlot,
} from "../plugin-ui/PluginComposerSlot";
import { PluginHeaderSlot } from "../plugin-ui/PluginHeaderSlot";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { ConversationStage } from "./ConversationStage";
import { ToolTimeline } from "./ToolTimeline";
import { PluginFrontend } from "../plugin-ui/PluginFrontend";
import { conversationViewState } from "./conversation-view-state";
import { conversationActor } from "../../../../shared/conversation-identity";
import { composerDraftKey, composerNodeDraftKey, updateComposerDraft } from "../../app/composer-draft-store";

interface Props {
  readonly workbenchView?: import("@modera/contracts").PluginUiDescriptor | undefined;
  readonly workbenchBusy?: boolean;
  readonly onOpenConversation: (id: import("@modera/contracts").SessionId) => Promise<void>;
  readonly onOpenScheduledTask: (source: NonNullable<Conversation["scheduledSource"]>) => void;
  readonly onOpenBranchSource: (source: NonNullable<Conversation["branchedFrom"]>) => Promise<void>;
  readonly onBranch: (messageId: string, editContent?: string) => Promise<import("@modera/contracts").SessionId | undefined>;
  readonly onRefresh: () => Promise<void>;
  readonly onPlugins: () => void;
  readonly onNewConversation: () => void;
  readonly projectId: string;
  readonly projectSelector?: React.ReactNode;
  readonly sourceTarget?:
    { sessionId: string; messageId: string; key: number } | undefined;
  readonly streams: Record<string, StreamState>;
  readonly selection: ModelSelection;
  readonly onSelection: (value: ModelSelection) => void;
  readonly draftGeneration: number;
  readonly onSend: (
    content: string,
    selection: ModelSelection,
    attachmentIds?: readonly string[],
    contextMode?: import("@modera/contracts").StartRunInput["contextMode"],
    contextInput?: string,
  ) => Promise<{ sessionId: string; runId: string }>;
  readonly conversation: Conversation | null;
  readonly profiles: readonly ModelProfile[];
  readonly onOpenSettings: () => void;
}

export function ChatWorkspace({
  workbenchView,
  workbenchBusy = false,
  onOpenConversation,
  onOpenScheduledTask,
  onOpenBranchSource,
  onBranch,
  onRefresh,
  onPlugins,
  onNewConversation,
  projectId,
  projectSelector,
  sourceTarget,
  streams,
  selection: selectedModel,
  onSelection,
  draftGeneration,
  onSend,
  conversation,
  profiles,
  onOpenSettings,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const panels = usePanels();
  const { descriptors, tools, revisions } = usePluginUi();
  const [workbenchHasContent, setWorkbenchHasContent] = useState(false);
  const workbenchWorkspace = useRef<string | undefined>(undefined);
  const [workbenchBinding, setWorkbenchBinding] = useState<{ projectId: string; contributionId: string; workspaceKey: string }>();
  const [, refreshWorkbenchModel] = useState(0);
  const [workbenchModelFailure, setWorkbenchModelFailure] = useState("");
  const modelKey = workbenchView && workbenchBinding?.projectId === projectId && workbenchBinding.contributionId === workbenchView.id ? workbenchModelKey(projectId, workbenchView.id, workbenchBinding.workspaceKey) : undefined;
  const workbenchModel = modelKey ? readWorkbenchModel(modelKey) : undefined;
  useEffect(() => setWorkbenchModelFailure(""), [modelKey]);
  const nextModel = workbenchModel ?? selectedModel;
  const roleKey = workbenchView?.conversationView?.roleTasks && workbenchBinding?.projectId === projectId && workbenchBinding.contributionId === workbenchView.id
    ? workbenchRoleKey(projectId, workbenchView.id, workbenchBinding.workspaceKey) : undefined;
  const workbenchRole = roleKey ? readWorkbenchRole(roleKey) : undefined;
  const [workbenchRoleFailure, setWorkbenchRoleFailure] = useState("");
  useEffect(() => setWorkbenchRoleFailure(""), [roleKey]);
  const changeRole = (roleId?: string) => {
    if (!roleKey) return;
    try { writeWorkbenchRole(roleKey, roleId); setWorkbenchRoleFailure(""); refreshWorkbenchModel(value => value + 1); }
    catch (cause) { setWorkbenchRoleFailure(String(cause)); }
  };
  const [workspaceLocation, setWorkspaceLocation] = useState<import("@modera/contracts").ConversationWorkspace>();
  const [workspaceFailure, setWorkspaceFailure] = useState("");
  useEffect(() => {
    if (!workbenchView) return;
    let alive = true;
    setWorkspaceFailure("");
    void window.modera.conversations.workspace(projectId, conversation?.id).then(result => {
      if (!alive) return;
      if (!result.ok) { setWorkspaceLocation(undefined); setWorkspaceFailure(result.error.message); return; }
      setWorkspaceLocation(result.value);
    }).catch(cause => { if (alive) { setWorkspaceLocation(undefined); setWorkspaceFailure(String(cause)); } });
    return () => { alive = false; };
  }, [workbenchView?.id, projectId, conversation?.id, conversation?.scheduledSource?.workspace?.path]);
  const visibleWorkspace = workspaceLocation?.projectId === projectId && workspaceLocation.sessionId === conversation?.id ? workspaceLocation : undefined;
  const changeSelection = (value: ModelSelection) => {
    if (!workbenchView) { onSelection(value); return; }
    if (!modelKey) return;
    try { writeWorkbenchModel(modelKey, value); setWorkbenchModelFailure(""); refreshWorkbenchModel(value => value + 1); }
    catch (cause) { setWorkbenchModelFailure(String(cause)); setError(String(cause)); }
  };
  const followupContexts = useRef<NonNullable<NonNullable<import("@modera/contracts").PluginUiView["conversationView"]>["followupContexts"]>>([]);
  const [visibleFollowupContexts, setVisibleFollowupContexts] = useState(followupContexts.current);
  const [contextPreview, setContextPreview] = useState<{ key: string; text: string; error: string; loading: boolean }>();
  const [contextPreviewOpen, setContextPreviewOpen] = useState(false);
  const importingMaterials = useRef(false);
  const [materialImporting, setMaterialImporting] = useState(false);
  useEffect(() => {
    if (!workbenchView) return;
    let alive = true;
    void window.modera.plugins.uiRequest({ id: workbenchView.id, projectId, sessionId: conversation?.id ?? "", locale: i18n.language }).then(view => {
      if (alive) {
        setWorkbenchHasContent(view.conversationView?.hasContent ?? true);
        followupContexts.current = view.conversationView?.followupContexts ?? [];
        setVisibleFollowupContexts(followupContexts.current);
        const key = view.conversationView?.workspaceKey;
        if (key && workbenchWorkspace.current && key !== workbenchWorkspace.current) {
          setDetailOpen(false);
          setFocusedNativeMessage("");
          onNewConversation();
        }
        workbenchWorkspace.current = key;
        setWorkbenchBinding(key ? { projectId, contributionId: workbenchView.id, workspaceKey: key } : undefined);
      }
    }).catch(() => { if (alive) setWorkbenchHasContent(true); });
    return () => { alive = false; };
  }, [workbenchView?.id, projectId, conversation?.id, conversation?.messages.length, conversation?.run?.status, i18n.language, revisions[workbenchView?.owner ?? ""], revisions["*"]]);
  const [conversationViewId, setConversationViewId] = useState("");
  useEffect(() => setConversationViewId(""), [projectId]);
  const conversationViews = descriptors.filter(item => item.conversationView && item.conversationView.placement !== "workbench" && item.slot === "workbench" && item.frontend);
  const activeConversationView = workbenchView ?? conversationViews.find(item => item.id === conversationViewId);
  const roleExecution = conversation?.delegateExecution;
  const selection = roleExecution?.selection ?? (workbenchView ? nextModel : selectedModel);
  const nativeRoleTask = !!roleExecution && !conversation.delegationSource && conversation.scheduledSource?.conversationMode === "native";
  const roleName = roleExecution?.roleName?.trim();
  const sourceLabel = nativeRoleTask
    ? roleName ? t("conversation.roleTaskSourceNamed", { name: roleName }) : t("conversation.roleTaskSource")
    : t("conversation.scheduledSource");
  const sourceBadge = conversation?.scheduledSource && <button
    type="button"
    className={`scheduled-conversation-badge${nativeRoleTask ? " role-task-conversation-badge" : ""}`}
    title={sourceLabel}
    onClick={() => onOpenScheduledTask(conversation.scheduledSource!)}
  >{nativeRoleTask ? <UserRound size={12} /> : <Clock size={12} />}<span>{sourceLabel}</span></button>;
  const taskSource = roleExecution && !conversation.delegationSource && conversation.scheduledSource?.conversationMode !== "native" ? conversation.scheduledSource : undefined;
  const taskFrontend = taskSource && descriptors.find(item => item.id === taskSource.workbenchId && item.owner === taskSource.owner && item.slot === "workbench" && item.frontend);
  const [taskTranscript, setTaskTranscript] = useState(false);
  useEffect(() => setTaskTranscript(false), [conversation?.id]);
  const stageDescriptor = descriptors.find(
    (item) => item.slot === "conversation.stage" && item.stage,
  );
  const [stageMode, setStageMode] = useState(
    () => localStorage.getItem("modera.conversation-stage") === "on",
  );
  const stagePanel = descriptors.find(
    (item) =>
      item.stageId === stageDescriptor?.id &&
      item.owner === stageDescriptor?.owner &&
      item.slot === "panel",
  );
  const stageTab = panels.tabs.find(
    (tab) => tab.stageId === stageDescriptor?.id,
  );
  const stagePlacement = stageTab ? "sidebar" : "immersive";
  const embedded =
    !!stageDescriptor?.stage?.embedded && (stageMode || !!stageTab);
  const immersive = !activeConversationView && embedded && !stageTab && stageMode;
  const stageActive = !activeConversationView && (stageMode || !!stageTab) && !!stageDescriptor;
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
  const setPlacement = (value: "immersive" | "sidebar") => {
    if (value === "sidebar" && stagePanel) {
      panels.open(
        stagePanel.id,
        localizeMetadata(stagePanel.launcher!, i18n.language).title,
      );
      setStageMode(false);
      localStorage.setItem("modera.conversation-stage", "off");
    } else if (value === "immersive") {
      moveStage(stageHome.current);
      if (stageTab) panels.close(stageTab.key);
      if (panels.visible) panels.toggle();
      setStageMode(true);
      localStorage.setItem("modera.conversation-stage", "on");
    }
  };
  useEffect(() => {
    const element = composerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setComposerHeight(element.offsetHeight + 28),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [focusedNativeMessage, setFocusedNativeMessage] = useState("");
  const pendingFocus = useRef<{ sessionId: string; messageId: string } | undefined>(undefined);
  const draftMessageId = conversation?.messages.some(message => message.id === focusedNativeMessage && message.role === "user") && (!pendingFocus.current || pendingFocus.current.sessionId === conversation.id)
    ? focusedNativeMessage : conversation?.messages.filter(message => message.role === "user").at(-1)?.id;
  const nodeDraftScope = workbenchView && workbenchBinding?.projectId === projectId && workbenchBinding.contributionId === workbenchView.id
    ? { contributionId: workbenchView.id, workspaceKey: workbenchBinding.workspaceKey, ...(draftMessageId ? { messageId: draftMessageId } : {}) } : undefined;
  const { input, setInput, attachments, setAttachments, restore, restoreQueue, references, setReferences } =
    useComposerDraft(projectId, conversation?.id, nodeDraftScope, draftGeneration);
  const [error, setError] = useState("");
  const detailLayout = useWorkbenchDetailLayout(workbenchView ? detailWidthKey(projectId, workbenchView.id) : undefined, i18n.language.startsWith("zh"), setError);
  const [stageWaiting, setStageWaiting] = useState(false);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const readingHistory = useRef(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailFullConversation, setDetailFullConversation] = useState(false);
  const [detailComposerHost, setDetailComposerHost] = useState<HTMLDivElement | null>(null);
  useEffect(() => { setDetailOpen(false); pendingFocus.current = undefined; }, [projectId, workbenchView?.id]);
  useEffect(() => { const target = pendingFocus.current; setFocusedNativeMessage(target && target.sessionId === conversation?.id ? target.messageId : ""); }, [projectId, conversation?.id]);
  useEffect(() => window.modera.surfaces.onFocusConversationMessage(value => {
    if (value.projectId !== projectId || !activeConversationView) return;
    if (value.mode === "select" && !detailOpen) return;
    setDetailOpen(true);
    setDetailFullConversation(false);
    if (value.sessionId !== conversation?.id) {
      if (!workbenchView) return;
      pendingFocus.current = value;
      void onOpenConversation(value.sessionId as import("@modera/contracts").SessionId).catch(cause => setError(String(cause)));
      return;
    }
    pendingFocus.current = value;
    setFocusedNativeMessage(value.messageId);
    readingHistory.current = true;
    requestAnimationFrame(() => {
      const target = Array.from(messagesRef.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).find(element => element.dataset.messageId === value.messageId);
      if (target && messagesRef.current) messagesRef.current.scrollTop += target.getBoundingClientRect().top - messagesRef.current.getBoundingClientRect().top;
      target?.focus({ preventScroll: true });
    });
  }), [projectId, conversation?.id, activeConversationView?.id, workbenchView, onOpenConversation, detailOpen]);
  useLayoutEffect(() => {
    if (!focusedNativeMessage) return;
    const target = Array.from(messagesRef.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).find(element => element.dataset.messageId === focusedNativeMessage);
    if (target && messagesRef.current) messagesRef.current.scrollTop += target.getBoundingClientRect().top - messagesRef.current.getBoundingClientRect().top;
  }, [focusedNativeMessage, conversation?.id]);
  const scrollToPending = useCallback(() => {
    const element = messagesRef.current;
    if (element && !readingHistory.current)
      element.scrollTop = element.scrollHeight;
  }, []);
  const stream = streams[conversation?.id ?? ""] ?? emptyStream;
  const running = Boolean(stream.runId);
  const interactions = running
    ? stream.toolCalls.filter(
        (call) =>
          !stream.toolResults.has(call.id) &&
          tools.some(
            (tool) =>
              tool.id === call.name.replace(/-/g, "_") &&
              tool.executionKind === "interaction",
          ),
      )
    : [];
  const toggleStage = () => {
    if (stageTab) {
      setPlacement("immersive");
      return;
    }
    const next = !stageMode;
    setStageMode(next);
    localStorage.setItem("modera.conversation-stage", next ? "on" : "off");
  };
  const visibleMessages = useMemo(() => {
    const saved = conversation?.messages ?? [];
    const ids = new Set(saved.map((m) => m.id));
    return [
      ...saved,
      ...(stream.savedMessages ?? []).filter((m) => !ids.has(m.id)),
    ];
  }, [conversation?.messages, stream.savedMessages]);
  const scopedDetail = useMemo(() => workbenchView && focusedNativeMessage && !detailFullConversation
    ? nativeDetailTurn(visibleMessages, focusedNativeMessage) : undefined,
  [workbenchView, focusedNativeMessage, detailFullConversation, visibleMessages]);
  const detailRunning = running && (!scopedDetail || scopedDetail.latest);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setClock(Date.now()), 250);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    setError("");
    stickToBottom.current = true;
    readingHistory.current = false;
  }, [conversation?.id, draftGeneration]);
  useLayoutEffect(() => {
    const element = messagesRef.current;
    if (element && !readingHistory.current)
      element.scrollTop = element.scrollHeight;
  }, [conversation, stream.content, stream.thinking, stream.toolCalls, stream.toolResults, stream.savedMessages]);
  useEffect(() => {
    const element = messagesRef.current;
    const content = element?.querySelector(".standard-conversation");
    if (!element || !content) return;
    const observer = new ResizeObserver(() => {
      scrollToPending();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [conversation?.id, scrollToPending]);
  useEffect(() => {
    if (!sourceTarget || sourceTarget.sessionId !== conversation?.id) return;
    const target = messagesRef.current?.querySelector<HTMLElement>(
      "[data-source-target]",
    );
    if (!target) return;
    readingHistory.current = true;
    stickToBottom.current = false;
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
  }, [sourceTarget, conversation?.id]);

  const cumulative = useMemo(
    () => conversationMetrics(conversation),
    [conversation],
  );

  async function resolveReferences(content: string, values: readonly import("@modera/contracts").ComposerContextReference[]): Promise<string> {
    return resolveContextReferences(content, values, async reference => {
      const result = await window.modera.composer.call({ projectId, ...(conversation ? { sessionId: conversation.id } : {}), id: reference.providerId, operation: "resolve", request: { locale: i18n.language, query: "", resourceId: reference.resourceId } });
      if (Array.isArray(result) || !("text" in result)) throw new Error(t("conversation.contextUnavailable"));
      return result;
    }, { unavailable: t("conversation.contextUnavailable"), changed: reference => t("conversation.contextChanged", { name: reference.title }), limit: t("conversation.contextLimit") });
  }
  async function saveBranchDraft(sessionId: string, draft: import("../../app/composer-draft-store").ComposerDraft): Promise<void> {
    let key = composerDraftKey(projectId, sessionId);
    if (workbenchView && workbenchBinding?.projectId === projectId && workbenchBinding.contributionId === workbenchView.id) {
      const result = await window.modera.conversations.get(sessionId as import("@modera/contracts").SessionId);
      if (!result.ok) throw new Error(result.error.message);
      if (!result.value) throw new Error("Branch conversation unavailable");
      if (result.value.projectId !== projectId) throw new Error("Branch project changed");
      const messageId = result.value.messages.filter(message => message.role === "user").at(-1)?.id;
      if (messageId) key = composerNodeDraftKey(projectId, sessionId, { contributionId: workbenchView.id, workspaceKey: workbenchBinding.workspaceKey, messageId });
    }
    if (!updateComposerDraft(key, draft)) throw new Error("Branch draft unavailable");
  }
  const nativeRequestGuard = useRef<(request: import("@modera/contracts").NativeConversationRequest) => void>(() => {});
  const nativeRequestSelection = useRef(nextModel);
  nativeRequestSelection.current = nextModel;
  nativeRequestGuard.current = request => {
    if (!workbenchView?.conversationView?.nativeRequests || request.projectId !== projectId || request.workbenchId !== workbenchView.id || request.workspaceKey !== workbenchWorkspace.current) throw new Error("Native conversation workspace changed");
    if (running || workbenchBusy) throw new Error(i18n.language.startsWith("zh") ? "请等待当前会话执行完成。" : "Wait for the current conversation to finish.");
    if (input.trim() || attachments.length || references.length) throw new Error(i18n.language.startsWith("zh") ? "请先发送或清空当前草稿。" : "Send or clear the current draft first.");
    const currentModel = readWorkbenchModel(workbenchModelKey(projectId, workbenchView.id, request.workspaceKey)) ?? selectedModel;
    nativeRequestSelection.current = currentModel;
    if (!modelAvailable(profiles, currentModel)) throw new Error(i18n.language.startsWith("zh") ? "请先选择可用的执行模型。" : "Select an available execution model first.");
  };
  const nativeRequestHandler = useRef<(request: import("@modera/contracts").NativeConversationRequest) => Promise<void>>(async () => {});
  const activeRoleScope = useRef(workbenchBinding);
  activeRoleScope.current = workbenchBinding;
  async function startWorkbenchConversation(content: string, selected: ModelSelection, attachmentIds: readonly string[], fresh: boolean, contextMode?: import("@modera/contracts").StartRunInput["contextMode"], contextInput?: string) {
    if (!fresh || !workbenchRole) return { ...await onSend(content, selected, attachmentIds, contextMode, contextInput), roleTask: false };
    const binding = workbenchBinding;
    if (!binding || !workbenchView?.conversationView?.roleTasks || binding.projectId !== projectId || binding.contributionId !== workbenchView.id || binding.workspaceKey !== workbenchWorkspace.current) throw new Error("Role task workspace changed");
    const receipt = await window.modera.plugins.startRoleTask({ id: binding.contributionId, projectId, sessionId: "", locale: i18n.language }, {
      workspaceKey: binding.workspaceKey, roleId: workbenchRole, content, selection: selected, ...(attachmentIds.length ? { attachmentIds } : {}), ...(contextMode === "compiled" ? { contextMode, ...(contextInput !== undefined ? { contextInput } : {}) } : {}),
    });
    return { ...receipt, roleTask: true, roleScope: binding };
  }
  async function openStartedRole(sessionId: string, scope: typeof workbenchBinding): Promise<void> {
    const active = activeRoleScope.current;
    if (!scope || !active || active.projectId !== scope.projectId || active.contributionId !== scope.contributionId || active.workspaceKey !== scope.workspaceKey) return;
    await onOpenConversation(sessionId as import("@modera/contracts").SessionId);
    setDetailOpen(true);
    setFocusedNativeMessage("");
  }
  nativeRequestHandler.current = async request => {
    let reserved = false;
    try {
      nativeRequestGuard.current(request);
      if (pendingRef.current) throw new Error("Native conversation request already pending");
      reserved = true; pendingRef.current = true; setPending(true);
      const content = await resolveReferences(request.content, request.references);
      nativeRequestGuard.current(request);
      await window.modera.surfaces.claimConversationRequest(request.requestId);
      nativeRequestGuard.current(request);
      onNewConversation();
      setFocusedNativeMessage(""); setDetailOpen(true);
      const started = await startWorkbenchConversation(content, nativeRequestSelection.current, [], true, request.references.length ? "compiled" : undefined, request.references.length ? request.content : undefined);
      await window.modera.surfaces.completeConversationRequest(request.requestId, undefined, { sessionId: started.sessionId, runId: started.runId });
      if (started.roleTask && "roleScope" in started) await openStartedRole(started.sessionId, started.roleScope);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      await window.modera.surfaces.completeConversationRequest(request.requestId, message.slice(0, 2000) || "Native conversation request failed").catch(() => {});
    } finally { if (reserved) { pendingRef.current = false; setPending(false); } }
  };
  useEffect(() => window.modera.surfaces.onConversationRequest(request => { void nativeRequestHandler.current(request); }), []);
  async function send(override?: string, timing: "after-turn" | "steer" = "after-turn"): Promise<void> {
    if (workbenchView && (running || workbenchBusy)) return;
    const content = override ?? input;
    if (
      (!running && !modelAvailable(profiles, selection)) ||
      (!content.trim() && !attachments.length && !references.length) ||
      pendingRef.current
    )
      return;
    pendingRef.current = true;
    if (workbenchView) setDetailOpen(true);
    setPending(true);
    setError("");
    const sendingAttachments = override === undefined ? attachments : [];
    const sourceMessageId = focusedNativeMessage || conversation?.messages.filter(message => message.role === "user").at(-1)?.id;
    const graphReference = workbenchView && conversation ? followupContexts.current.find(item => item.sessionId === conversation.id && item.messageId === sourceMessageId)?.reference : undefined;
    const sendingReferences = [...(override === undefined ? references : []), ...(graphReference ? [graphReference] : [])];
    if (override === undefined) {
      setInput("");
      setAttachments([]);
      setReferences([]);
    }
    stickToBottom.current = true;
    readingHistory.current = false;
    let startedRoleSession: string | undefined;
    try {
      const resolvedContent = await resolveReferences(content, sendingReferences);
      if (workbenchView && conversation && focusedNativeMessage) {
        const history = conversation.messages;
        const index = history.findIndex(message => message.id === focusedNativeMessage);
        const nextUser = history.findIndex((message, position) => position > index && message.role === "user");
        if (index >= 0 && nextUser > index) {
          const branchId = await onBranch(history[nextUser - 1]!.id);
          if (!branchId) throw new Error("Conversation changed before branching");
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
        });
      } else {
        const started = await startWorkbenchConversation(
          resolvedContent,
          selection,
          sendingAttachments.map((item) => item.id),
          !conversation,
          graphReference ? "compiled" : undefined,
          graphReference ? content : undefined,
        );
        if (started.roleTask && "roleScope" in started) { startedRoleSession = started.sessionId; await openStartedRole(started.sessionId, started.roleScope); }
      }
    } catch (cause) {
      if (override === undefined && !startedRoleSession) {
        restore({ input: content, attachments: sendingAttachments, references: sendingReferences });
      }
      setError(`${startedRoleSession ? (i18n.language.startsWith("zh") ? "角色任务已启动，请勿重复发送。" : "Role task started; do not resend. ") : ""}${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  const activeMetrics = stream.metrics ?? (running ? {
    model: selection.model,
    durationMs: 0,
    thinkingDurationMs: 0,
    thinkingTokens: 0,
    thinkingTokensEstimated: true,
    usage: { inputTokens: 0, outputTokens: 0 },
    usageSource: "estimate" as const,
  } : undefined);
  const liveMetrics = activeMetrics
    ? {
        ...activeMetrics,
        thinkingDurationMs:
          activeMetrics.thinkingDurationMs +
          (running &&
          stream.thinking &&
          !stream.content &&
          !stream.toolCalls.length
            ? Math.max(0, clock - stream.startedAt - activeMetrics.durationMs)
            : 0),
        durationMs: running
          ? Math.max(activeMetrics.durationMs, clock - stream.startedAt)
          : activeMetrics.durationMs,
      }
    : undefined;
  const liveMessage =
    running || stream.content || stream.thinking
      ? {
          id: "stream",
          ...(stream.messagePhase ? { phase: stream.messagePhase } : {}),
          role: "assistant" as const,
          content: stream.content,
          thinking: stream.thinking,
          toolCalls: stream.toolCalls,
          createdAt: "",
          ...(liveMetrics ? { metrics: liveMetrics } : {}),
        }
      : undefined;
  const nativeViewState = useMemo(() => conversationViewState(conversation?.id ?? "", visibleMessages, running && stream.runId ? { text: stream.content, thinking: stream.thinking, runId: stream.runId } : undefined, conversation?.run, conversation ? conversationActor(conversation) : undefined), [conversation?.id, conversation?.run, conversation?.delegateExecution, conversation?.delegationSource, visibleMessages, running, stream.runId, stream.content, stream.thinking]);
  const centered = !activeConversationView && !conversation?.messages.length && !running && !pending && !stageActive && !conversation?.toolExecution;
  const nativeEmpty = !!activeConversationView && (workbenchView ? !workbenchHasContent && !pending : !conversation?.messages.length && !running && !pending);
  const previewSource = focusedNativeMessage || conversation?.messages.filter(message => message.role === "user").at(-1)?.id;
  const automaticContext = workbenchView && conversation ? visibleFollowupContexts.find(item => item.sessionId === conversation.id && item.messageId === previewSource)?.reference : undefined;
  const previewScope = automaticContext ? JSON.stringify([projectId, conversation?.id, automaticContext.providerId, automaticContext.resourceId]) : "";
  const previewKey = automaticContext ? JSON.stringify([previewScope, i18n.language, input, references, automaticContext.revision]) : "";
  const previewResolver = useRef<() => Promise<string>>(async () => "");
  previewResolver.current = () => resolveReferences(input, automaticContext ? [...references, automaticContext] : references);
  useEffect(() => {
    if (!contextPreviewOpen || !previewKey) return;
    let current = true;
    setContextPreview({ key: previewKey, text: "", error: "", loading: true });
    void previewResolver.current().then(text => {
      if (current) setContextPreview({ key: previewKey, text, error: "", loading: false });
    }).catch(cause => {
      if (current) setContextPreview({ key: previewKey, text: "", error: String(cause), loading: false });
    });
    return () => { current = false; };
  }, [contextPreviewOpen, previewKey]);
  useEffect(() => setContextPreviewOpen(false), [previewScope]);
  const conversationViewSwitch = !workbenchView && conversationViews.length > 0 ? <div role="group" aria-label={i18n.language.startsWith("zh") ? "会话视图" : "Conversation view"}>
    <ChatToolbarButton aria-pressed={!activeConversationView} onClick={() => setConversationViewId("")}><MessagesSquare size={16} />{i18n.language.startsWith("zh") ? "对话" : "Chat"}</ChatToolbarButton>
    {conversationViews.map(item => <ChatToolbarButton key={item.id} aria-pressed={activeConversationView?.id === item.id} onClick={() => setConversationViewId(item.id)}><GitBranch size={16} />{localizeMetadata(item.conversationView!, i18n.language).title}</ChatToolbarButton>)}
  </div> : null;
  // Native task chat bypasses the owning workbench's conversation surface.
  if (taskSource && taskFrontend && conversation && !taskTranscript) return <section className="workspace task-conversation-workspace">
    <ChatTopbar className="topbar" title={conversation.title} titleAccessory={sourceBadge} actions={<ChatToolbarButton onClick={() => setTaskTranscript(true)}><FileText size={16} />{i18n.language.startsWith("zh") ? "执行记录" : "Execution records"}</ChatToolbarButton>} />
    <div className="task-conversation-surface"><PluginFrontend panel request={{id: taskFrontend.id, sessionId: conversation.id, resource: taskSource.taskId, locale: i18n.language}} /></div>
    <ToolApprovals sessionId={conversation.id} onPendingChange={scrollToPending} />
  </section>;
  return (
    <section
      ref={detailLayout.ref}
      data-native-detail-narrow={workbenchView ? detailLayout.narrow : undefined}
      data-panel-resizing={detailLayout.resizing || undefined}
      onDragOverCapture={event => {
        if (nativeEmpty && workbenchView?.conversationView?.materialDropAction && event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "copy"; }
      }}
      onDropCapture={event => {
        if (!nativeEmpty || !workbenchView?.conversationView?.materialDropAction || !event.dataTransfer.files.length) return;
        event.preventDefault(); event.stopPropagation();
        if (importingMaterials.current) return;
        const files = Array.from(event.dataTransfer.files), id = workbenchView.id;
        if (files.length > 8 || files.some(file => file.size > 25 * 1024 * 1024)) { setError(i18n.language.startsWith("zh") ? "最多导入 8 个文件，每个不超过 25 MiB。" : "Import up to 8 files, at most 25 MiB each."); return; }
        importingMaterials.current = true; setMaterialImporting(true); setError("");
        void Promise.all(files.map(async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }))).then(files => window.modera.surfaces.importMaterials({ id, projectId, locale: i18n.language, files })).catch(cause => setError(String(cause))).finally(() => { importingMaterials.current = false; setMaterialImporting(false); });
      }}
      className={`workspace${activeConversationView ? " native-conversation-view" : ""}${workbenchView ? " native-workbench" : ""}${workbenchView && detailOpen ? " native-detail-open" : ""}${nativeEmpty ? " native-conversation-empty" : ""}${centered ? " new-conversation" : ""}${immersive ? " immersive-stage" : ""}${stageModal && immersive ? " stage-modal-open" : ""}`}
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
      <ChatTopbar className="topbar" title={workbenchView?.workbench ? localizeMetadata(workbenchView.workbench, i18n.language).title : conversation?.title ?? t("conversation.new")} titleAccessory={<>
        {sourceBadge}
        {conversation?.delegationSource && <button type="button" className="scheduled-conversation-badge" onClick={() => void onOpenConversation(conversation.delegationSource!.parentSessionId).catch(cause => setError(String(cause)))}><GitBranch size={12} />{t("conversation.parentConversation")}</button>}
        {conversation?.branchedFrom && <button type="button" className="scheduled-conversation-badge" onClick={() => {
          void onOpenBranchSource(conversation.branchedFrom!).catch(cause => setError(String(cause)));
        }}><GitBranch size={12} />{t("conversation.branchSource")}</button>}
      </>} actions={<>
          {conversationViewSwitch}
          {workbenchView?.conversationView?.sessionMountAction && modelKey && workbenchBinding && <WorkbenchSessionPicker key={`sessions:${modelKey}`} projectId={projectId} contributionId={workbenchView.id} workspaceKey={workbenchBinding.workspaceKey} actionId={workbenchView.conversationView.sessionMountAction} disabled={running || workbenchBusy || pending} onMounted={view => setWorkbenchHasContent(view.conversationView?.hasContent ?? true)} />}
          {workbenchView && <WorkbenchExecutionSettings key={modelKey ?? `${projectId}:${workbenchView.id}`} profiles={profiles} selection={nextModel} overridden={!!workbenchModel} available={!!modelKey} disabled={!modelKey || running || workbenchBusy || pending} modelFailure={workbenchModelFailure} {...(roleKey && workbenchBinding ? { roleRequest: { id: workbenchView.id, projectId, sessionId: "", locale: i18n.language }, ...(workbenchRole ? { roleId: workbenchRole } : {}), roleFailure: workbenchRoleFailure, onRoleChange: changeRole } : {})} {...(roleExecution ? { currentRole: { name: conversationActor(conversation!)?.name ?? (i18n.language.startsWith("zh") ? "角色任务" : "Role task"), selection: roleExecution.selection } } : {})} {...(visibleWorkspace ? { workspace: visibleWorkspace } : {})} workspaceFailure={workspaceFailure} onChange={changeSelection} onSettings={onOpenSettings} onReset={() => {
              if (!modelKey) return;
              try { writeWorkbenchModel(modelKey); setWorkbenchModelFailure(""); refreshWorkbenchModel(value => value + 1); }
              catch (cause) { setWorkbenchModelFailure(String(cause)); setError(String(cause)); }
            }} />}
          {workbenchView && !nativeEmpty && <ChatToolbarButton title={i18n.language.startsWith("zh") ? "独立新问题" : "New independent question"} aria-label={i18n.language.startsWith("zh") ? "独立新问题" : "New independent question"} disabled={running || workbenchBusy || pending} onClick={() => {
            pendingFocus.current = undefined;
            setFocusedNativeMessage("");
            onNewConversation();
            setDetailOpen(true);
            requestAnimationFrame(() => composerRef.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus());
          }}><Plus size={16} /></ChatToolbarButton>}
          {workbenchView && !nativeEmpty && <ChatToolbarButton title={i18n.language.startsWith("zh") ? "会话记录" : "Conversation"} aria-label={i18n.language.startsWith("zh") ? "会话记录" : "Conversation"} aria-pressed={detailOpen} onClick={() => setDetailOpen(value => !value)}><MessagesSquare size={16} /><span className="native-record-label">{i18n.language.startsWith("zh") ? "会话记录" : "Conversation"}</span></ChatToolbarButton>}
          {taskSource && taskFrontend && <ChatToolbarButton onClick={() => setTaskTranscript(false)}><MessagesSquare size={16} />{i18n.language.startsWith("zh") ? "任务对话" : "Task conversation"}</ChatToolbarButton>}
          <PluginHeaderSlot />
          <PluginOverlaySlot />
          {stageDescriptor?.stage && (
            <ChatToolbarButton
              className="stage-toggle"
              aria-pressed={stageActive}
              title={
                stageMode
                  ? i18n.language.startsWith("zh")
                    ? "切换到标准对话"
                    : "Switch to standard chat"
                  : localizeMetadata(stageDescriptor.stage, i18n.language).title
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
          {!panels.visible && (
            <ChatToolbarButton
              className="panel-toggle"
              aria-label={
                i18n.language.startsWith("zh") ? "切换侧栏" : "Toggle sidebar"
              }
              aria-expanded={panels.visible}
              onClick={panels.toggle}
            >
              <PanelRight size={17} />
            </ChatToolbarButton>
          )}
      </>} />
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
              live={liveMessage}
              stream={stream}
              waiting={stageWaiting || !!interactions.length}
              error={error || stream.error}
            />,
            stageElement,
          )}
        </aside>
      )}
      {materialImporting && <div className="native-material-import-status" role="status">{i18n.language.startsWith("zh") ? "正在导入材料…" : "Importing materials…"}</div>}
      {activeConversationView && <div className="native-conversation-graph"><PluginFrontend panel retainConversation={!!workbenchView} conversation={nativeViewState} request={{ id: activeConversationView.id, projectId, sessionId: conversation?.id ?? "", locale: i18n.language }} /></div>}
      <div className={workbenchView ? "native-detail-shell" : "native-records-inline"} hidden={!!workbenchView && !detailOpen}>
      {workbenchView && detailOpen && detailLayout.resizeHandle}
      {workbenchView && <header className="native-detail-header"><strong>{conversation?.title ?? t("conversation.new")}</strong>{focusedNativeMessage && <ChatToolbarButton aria-pressed={detailFullConversation} aria-label={i18n.language.startsWith("zh") ? "切换完整会话" : "Toggle full conversation"} onClick={() => setDetailFullConversation(value => !value)}><MessagesSquare size={16} /><span>{i18n.language.startsWith("zh") ? detailFullConversation ? "当前轮次" : "完整会话" : detailFullConversation ? "This turn" : "Full conversation"}</span></ChatToolbarButton>}<ChatToolbarButton aria-label={i18n.language.startsWith("zh") ? "关闭会话详情" : "Close conversation details"} onClick={() => setDetailOpen(false)}><X size={16} /></ChatToolbarButton></header>}
      <MessageScroller
        key={conversation?.id ?? "draft"}
        className="conversation-scroller"
        navigation={!stageActive && !immersive ? "rail" : undefined}
        followOutput={false}
        busy={running}
        onFollowChange={following => { readingHistory.current = !following; stickToBottom.current = following; }}
        viewportClassName={
          immersive || (stageActive && !embedded)
            ? "messages stage-mode"
            : "messages"
        }
        viewportRef={messagesRef}
        viewportProps={{ onClickCapture: (event) => {
          if (
            (event.target as Element).closest(
              "summary, .mu-agent-reasoning > button, .mu-agent-activity-toggle, .process-group-toggle, .mu-tool-execution-summary",
            )
          )
            readingHistory.current = true;
        },
        onWheel: (event) => {
          const el = messagesRef.current;
          if (event.deltaY < 0) readingHistory.current = true;
          else if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80)
            readingHistory.current = false;
        },
        onScroll: () => {
          const element = messagesRef.current;
          if (element)
            stickToBottom.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              80;
        } }}
      >
        {stageActive && !embedded && stageDescriptor?.stage ? (
          <ConversationStage
            key={`${conversation?.id ?? "draft"}:${stageDescriptor.id}`}
            descriptor={stageDescriptor}
            sessionId={conversation?.id ?? ""}
            messages={visibleMessages}
            live={liveMessage}
            stream={stream}
            waiting={stageWaiting}
            error={error || stream.error}
            contextId={conversation?.id ?? "draft"}
            placement="immersive"
            composerHeight={0}
            onPlacement={setPlacement}
            onModal={setStageModal}
          />
        ) : !immersive ? (
          <ChatMessageList className="standard-conversation">
            {conversation && (!workbenchView || detailFullConversation || !focusedNativeMessage) && <MessageBookmarkList conversation={conversation} onJump={id => {
              const target = Array.from(messagesRef.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).find(element => element.dataset.messageId === id);
              if (!target) { setError(t("conversation.bookmarkUnavailable")); return; }
              readingHistory.current = true;
              stickToBottom.current = false;
              target.scrollIntoView({ block: "center" });
              target.focus({ preventScroll: true });
            }} />}
            {!centered && !conversation?.messages.length && !running && (
              <ChatEmptyState
                className="empty-state"
                icon={<AppMark />}
                title={t("conversation.emptyTitle")}
                description={t("conversation.emptyDescription")}
              />
            )}
            <ConversationMessages
              deletion={conversation && !conversation.delegationSource && !taskSource ? { sessionId: conversation.id, projectId, refresh: onRefresh, disabled: running || pending } : undefined}
              bookmarks={conversation ? { ids: conversation.bookmarkedMessageIds ?? [], set: async (messageId, bookmarked) => {
                await window.modera.conversations.setBookmark(conversation.id, projectId, messageId, bookmarked);
                await onRefresh();
              } } : undefined}
              onQuote={conversation?.delegationSource || taskSource || (workbenchView && (running || workbenchBusy)) ? undefined : (message, mode = "quote", passage) => {
                if (mode === "ask" || mode === "explain" || mode === "explore") {
                  if (pendingRef.current || !passage?.trim() || passage.length > 16000) return;
                  pendingRef.current = true;
                  setPending(true);
                  const prompt = mode === "explore" ? passage.split(/\r?\n/).map(line => `> ${line}`).join("\n") + "\n\n" : (i18n.language.startsWith("zh")
                    ? mode === "explain" ? "请解释这段内容：" : "针对这段内容提问："
                    : mode === "explain" ? "Explain this passage:" : "Ask about this passage:") + "\n\n" + passage.split(/\r?\n/).map(line => `> ${line}`).join("\n") + "\n\n";
                  const sourceIndex = conversation?.messages.findIndex(item => item.id === message.id) ?? -1;
                  const sourceUser = sourceIndex < 0 ? undefined : conversation?.messages.slice(0, sourceIndex + 1).reverse().find(item => item.role === "user");
                  const graphReference = workbenchView && conversation && sourceUser ? followupContexts.current.find(item => item.sessionId === conversation.id && item.messageId === sourceUser.id)?.reference : undefined;
                  const branchReferences = graphReference ? [graphReference] : [];
                  return (mode === "explore" ? Promise.resolve(prompt) : resolveReferences(prompt, branchReferences)).then(async resolvedPrompt => {
                    const id = await onBranch(message.id);
                    if (id) {
                      setFocusedNativeMessage("");
                      if (mode === "explore") {
                        if (workbenchView) setDetailOpen(true);
                        await saveBranchDraft(id, { input: prompt, attachments: [], references: branchReferences });
                      } else if (workbenchView) {
                        setDetailOpen(true);
                        try { await onSend(resolvedPrompt, selection, [], graphReference ? "compiled" : undefined, graphReference ? prompt : undefined); }
                        catch (cause) {
                          await saveBranchDraft(id, { input: prompt, attachments: [], references: branchReferences });
                          throw cause;
                        }
                      } else updateComposerDraft(composerDraftKey(projectId, id), { input: prompt, attachments: [] });
                      requestAnimationFrame(() => composerRef.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus());
                    }
                  }).catch(cause => { setError(String(cause)); }).finally(() => { pendingRef.current = false; setPending(false); });
                }
                if (mode === "regenerate") {
                  const history = conversation?.messages ?? [];
                  const index = history.findIndex(item => item.id === message.id);
                  const user = index < 0 ? undefined : history.slice(0, index).reverse().find(item => item.role === "user" && !item.delegationReport);
                  if (!user) { setError(t("conversation.regenerateUnavailable")); return; }
                  if (pendingRef.current) return;
                  pendingRef.current = true;
                  setPending(true);
                  return onBranch(user.id, user.content).catch(cause => { setError(String(cause)); throw cause; }).finally(() => { pendingRef.current = false; setPending(false); });
                }
                if (mode === "branch" || mode === "edit") {
                  if (pendingRef.current) return;
                  pendingRef.current = true;
                  setPending(true);
                  return onBranch(message.id, mode === "edit" ? message.content : undefined).catch(cause => { setError(String(cause)); throw cause; }).finally(() => { pendingRef.current = false; setPending(false); });
                }
                if (mode === "restore") {
                  const ids = new Set([...attachments, ...(message.attachments ?? [])].map(file => file.id));
                  if (ids.size > 8) { setError(t("attachments.limit")); return; }
                  restore({ input: message.content, attachments: message.attachments ?? [] });
                } else restore({ input: message.content.split(/\r?\n/).map(line => `> ${line}`).join("\n") + (input ? "" : "\n\n"), attachments: [] });
                setComposerCollapsed(false);
                requestAnimationFrame(() => composerRef.current?.querySelector("textarea")?.focus());
              }}
              sourceMessageId={
                focusedNativeMessage || (sourceTarget?.sessionId === conversation?.id
                  ? sourceTarget?.messageId
                  : undefined)
              }
              runMetrics={scopedDetail && !scopedDetail.latest ? undefined : running ? liveMetrics : conversation?.run?.metrics}
              stopped={(!scopedDetail || scopedDetail.latest) && conversation?.run?.status === "cancelled"}
              messages={scopedDetail?.messages ?? visibleMessages}
              running={detailRunning}
              liveResults={stream.toolResults}
              compaction={stream.compaction}
              live={scopedDetail && !scopedDetail.latest ? undefined : liveMessage}
            />
            <ToolApprovals
              onWaitingChange={setStageWaiting}
              {...(conversation ? { sessionId: conversation.id } : {})}
              onPendingChange={scrollToPending}
            />
            {detailRunning &&
              !stream.content &&
              !stream.thinking &&
              !stream.toolCalls.length && (
                <p className="waiting">{t("conversation.waiting")}</p>
              )}
            {(error || stream.error) && (
              <p role="alert" className="run-error">
                {t("conversation.error")}：{error || stream.error}
              </p>
            )}
            {cumulative && !running && !scopedDetail && (
              <RunStatistics metrics={cumulative} cumulative />
            )}
          </ChatMessageList>
        ) : null}
        {immersive && !!interactions.length && (
          <div className="stage-interactions">
            <ToolTimeline
              calls={interactions}
              results={stream.toolResults}
              running
              initiallyExpanded
            />
          </div>
        )}
        {immersive && (
          <ToolApprovals
            onWaitingChange={setStageWaiting}
            {...(conversation ? { sessionId: conversation.id } : {})}
            onPendingChange={scrollToPending}
          />
        )}
      </MessageScroller>
      {workbenchView && <footer className="native-detail-footer"><div className="native-detail-composer-host" ref={setDetailComposerHost} /></footer>}
      </div>
      {conversation?.toolExecution && !taskSource && !running && (
        <div className="execution-recovery" role="status">
          <strong>{t("conversation.recoveryTitle")}</strong>
          <p>
            {t("conversation.recoveryHelp", {
              saved: conversation.toolExecution.results.length,
              total:
                conversation.toolExecution.assistant.toolCalls?.length ?? 0,
            })}
          </p>
          <button
            type="button"
            disabled={pending || !selection.profileId || !selection.model}
            onClick={() => void send(t("conversation.recoveryInstruction"))}
          >
            {t("conversation.recoveryContinue")}
          </button>
        </div>
      )}
      {taskSource ? <div className="child-conversation-controls"><button type="button" onClick={() => taskFrontend ? setTaskTranscript(false) : onOpenScheduledTask(taskSource)}>{i18n.language.startsWith("zh") ? "返回任务问答" : "Return to task questions"}</button></div> : conversation?.delegationSource ? <div className="child-conversation-controls">
        <p>{t("conversation.childManaged")}</p>
        {running && stream.runId && <button type="button" onClick={() => void runApi.cancel(stream.runId!).catch(cause => setError(String(cause)))}>{t("conversation.stopChild")}</button>}
      </div> : <WorkbenchComposerPlacement enabled={!!workbenchView && !nativeEmpty} target={detailComposerHost}><ChatComposerDock
        className={`composer-with-accessory${immersive && composerCollapsed ? " composer-collapsed" : ""}${running && liveMetrics ? " composer-run-panel-open" : ""}`}
        ref={composerRef}
      >
        {immersive && (
          <div className="stage-composer-handle">
            <button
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
            </button>
            {composerCollapsed && running && (
              <button
                type="button"
                onClick={() => {
                  if (stream.runId)
                    void runApi
                      .cancel(stream.runId)
                      .catch((cause) => setError(String(cause)));
                }}
              >
                {i18n.language.startsWith("zh") ? "停止" : "Stop"}
              </button>
            )}
          </div>
        )}
        {conversation && (
          <QueuedInputs key={conversation.id} conversation={conversation} onRefresh={onRefresh}
            selection={selection} running={running} runId={stream.runId}
            steerAvailable={profiles.find(profile => profile.id === selection.profileId)?.connection?.kind !== "agent"}
            onRestoreQueue={restoreQueue}
            onRestore={message => restore({ input: message.content, attachments: message.attachments ?? [] })} />
        )}
        {(centered || nativeEmpty) && <>
          <ChatEmptyState className="empty-state" icon={<AppMark />} title={t("conversation.emptyTitle")} description={t("conversation.emptyDescription")} />
          {projectSelector}
        </>}
        {workbenchView && !nativeEmpty && focusedNativeMessage && <div className="native-follow-source"><GitBranch size={14} /><span>{i18n.language.startsWith("zh") ? "追问来源：" : "Follow-up from: "}{conversation?.messages.find(message => message.id === focusedNativeMessage)?.content.slice(0, 100)}</span><ChatToolbarButton aria-label={i18n.language.startsWith("zh") ? "清除追问来源" : "Clear follow-up source"} disabled={running || workbenchBusy} onClick={() => setFocusedNativeMessage("")}><X size={14} /></ChatToolbarButton></div>}
        {automaticContext && <details key={previewScope} className="native-context-preview" onToggle={event => setContextPreviewOpen(event.currentTarget.open)}><summary>{i18n.language.startsWith("zh") ? "本次问题与上下文" : "Question and context"}</summary>{contextPreview?.key === previewKey && (contextPreview.loading ? <span role="status">{t("conversation.contextSearching")}</span> : contextPreview.error ? <p role="alert">{contextPreview.error}</p> : <pre>{contextPreview.text}</pre>)}</details>}
        <PluginComposerSlot
          selection={selection}
          disabled={running || pending}
        />
        <ChatComposer
          onPlugins={onPlugins}
          onNewConversation={onNewConversation}
          references={references}
          onReferences={setReferences}
          projectId={projectId}
          sessionId={conversation?.id}
          inputHistory={(conversation?.messages ?? [])
            .filter((message) => message.role === "user" && !message.delegationReport && message.content)
            .map((message) => message.content)
            .reverse()}
          key={`${conversation?.id ?? "draft"}:${draftGeneration}`}
          attachments={attachments}
          onAttachments={setAttachments}
          onAttachmentError={setError}
          input={input}
          context={stream.metrics?.context ?? cumulative?.context}
          liveMetrics={liveMetrics}
          runKey={stream.runId ?? undefined}
          runActivity={stream.toolCalls.some(call => !stream.toolResults.has(call.id)) ? "tool" : stream.content || stream.thinking ? "generating" : "waiting"}
          runOutcome={stream.outcome}
          compacting={running && stream.compaction === "running"}
          onInput={setInput}
          selection={selection}
          onSelection={changeSelection}
          selectionLocked={!!roleExecution}
          profiles={profiles}
          running={running}
          pending={pending || (!!workbenchView && (workbenchBusy || running))}
          waitForCompletion={!!workbenchView}
          onSettings={onOpenSettings}
          onSend={() => void send()}
          onSteer={() => void send(undefined, "steer")}
          onCancel={() => {
            if (stream.runId)
              void runApi
                .cancel(stream.runId)
                .catch((cause: unknown) => setError(String(cause)));
          }}
        />
      </ChatComposerDock></WorkbenchComposerPlacement>}
    </section>
  );
}

function WorkbenchComposerPlacement({ enabled, target, children }: { enabled: boolean; target: HTMLElement | null; children: React.ReactNode }): React.ReactNode {
  return enabled ? target ? createPortal(children, target) : null : children;
}
