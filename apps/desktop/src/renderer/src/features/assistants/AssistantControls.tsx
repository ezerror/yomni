import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  unwrapHostResult,
  type AssistantSummary,
  type ConversationExecutorCatalog,
  type ConversationExecutorRef,
  type ConversationSummary,
  type ModelProfile,
  type ModelSelection,
  type ReasoningEffort,
  type SessionId,
  type ToolSettingsSnapshot,
} from "@anypal/contracts";
import {
  Button,
  AssistantOverviewPanel,
  AssistantProfileForm,
  AssistantProfileLayout,
  DialogNotice,
  IconButton,
  Menu,
  ModelSelect,
  MultiSelect,
  Select,
  Tooltip,
  type ChatModelOption,
  type ChoiceOption,
  type MenuItem,
} from "@anypal/ui";
import {
  Bot,
  Brain,
  Clock,
  Folder,
  History,
  ListTodo,
  PanelRight,
  Settings,
  Wrench,
  X,
} from "@anypal/ui/icons";
import { reportOperationError } from "../errors/operation-error-events";
import { AssistantDialogs, useAssistantDialogs } from "./AssistantDialogs";
import type { AssistantsController } from "./useAssistants";
import {
  AssistantMemoryPage,
  AssistantTasksPage,
  useAssistantTaskList,
} from "./AssistantProfilePages";
import "./assistant-controls.css";

const INHERIT_MODEL = "inherit";
const referenceKey = (reference: ConversationExecutorRef) =>
  JSON.stringify([reference.source, reference.id]);
const modelKey = (profileId: string, model: string) =>
  JSON.stringify([profileId, model]);

export type AssistantProfileSectionId =
  | "general"
  | "memory"
  | "subagents"
  | "tools"
  | "tasks"
  | "workspace";

export interface AssistantControlsProps {
  assistants: AssistantsController;
  active?: AssistantSummary | undefined;
  profiles: readonly ModelProfile[];
  projectId: string;
  sessionId?: SessionId | undefined;
  onOpenWorkspace?: (() => void) | undefined;
  onProfileOpenChange?: ((open: boolean) => void) | undefined;
  onToggleOverview?: (() => void) | undefined;
  overviewOpen?: boolean | undefined;
  onCreated?: ((assistant: AssistantSummary) => void) | undefined;
  onOpenConversation?:
    | ((conversation: ConversationSummary) => void | Promise<void>)
    | undefined;
}

/** Defaults edit the existing identity profile; the shell only places these controls. */
export function useAssistantControls({
  assistants,
  active,
  profiles,
  projectId,
  sessionId,
  onOpenWorkspace,
  onProfileOpenChange,
  onToggleOverview,
  overviewOpen,
  onCreated,
  onOpenConversation,
}: AssistantControlsProps) {
  const { t, i18n } = useTranslation("assistants");
  const dialogs = useAssistantDialogs(
    assistants,
    onCreated ? { onCreated } : {},
  );
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileSection, setProfileSection] =
    useState<AssistantProfileSectionId>("general");
  const [profileAssistantId, setProfileAssistantId] = useState<string>();
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileFailed, setProfileFailed] = useState(false);
  const profileAssistant = assistants.items.find(
    (item) => item.id === (profileAssistantId ?? active?.id),
  );
  const profileValue = useMemo(
    () => ({
      name: profileAssistant?.name ?? "",
      prompt: profileAssistant?.prompt ?? "",
      memoryEnabled: profileAssistant?.memoryEnabled ?? true,
    }),
    [
      profileAssistant?.name,
      profileAssistant?.prompt,
      profileAssistant?.memoryEnabled,
    ],
  );
  const taskList = useAssistantTaskList(
    profileOpen ? profileAssistant?.id : active?.id,
  );
  const openProfile = useCallback(
    (section: AssistantProfileSectionId = "general", assistant = active) => {
      if (!assistant) return;
      setProfileAssistantId(assistant.id);
      setProfileSection(section);
      setProfileFailed(false);
      setProfileOpen(true);
      onProfileOpenChange?.(true);
    },
    [active, onProfileOpenChange],
  );
  const closeProfile = useCallback(() => {
    setProfileOpen(false);
    onProfileOpenChange?.(false);
  }, [onProfileOpenChange]);
  useEffect(() => {
    if (profileOpen && profileAssistantId !== active?.id) closeProfile();
  }, [active?.id]);
  useEffect(() => {
    if (
      profileOpen &&
      profileAssistantId &&
      !assistants.loading &&
      !assistants.loadError &&
      !assistants.items.some((item) => item.id === profileAssistantId)
    )
      closeProfile();
  }, [
    assistants.items,
    assistants.loading,
    assistants.loadError,
    profileAssistantId,
    profileOpen,
    closeProfile,
  ]);
  const [selection, setSelection] = useState<ModelSelection | null>(null);
  const [toolMode, setToolMode] = useState<"inherit" | "custom">("inherit");
  const [toolIds, setToolIds] = useState<string[]>([]);
  const [childReferences, setChildReferences] = useState<
    readonly ConversationExecutorRef[]
  >([]);
  const [toolSnapshot, setToolSnapshot] = useState<ToolSettingsSnapshot | null>(
    null,
  );
  const [executorCatalog, setExecutorCatalog] =
    useState<ConversationExecutorCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [historyEntries, setHistory] = useState<readonly ConversationSummary[]>(
    [],
  );
  const history = useMemo(
    () => historyEntries.filter((entry) => entry.assistant?.id === active?.id),
    [historyEntries, active?.id],
  );
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const catalogVersion = useRef(0);
  const historyVersion = useRef(0);
  const activeId = useRef(active?.id);
  activeId.current = active?.id;

  useEffect(() => {
    if (!dialogs.settingsOpen && !profileOpen) return;
    const saved = dialogs.settingsOpen
      ? dialogs.editingAssistant
      : profileAssistant;
    setSelection(saved?.selection ?? null);
    setToolMode(Array.isArray(saved?.tools) ? "custom" : "inherit");
    setToolIds(Array.isArray(saved?.tools) ? [...saved.tools] : []);
    setChildReferences(saved?.childAgents ?? []);
  }, [
    dialogs.settingsOpen,
    dialogs.editingAssistant,
    profileOpen,
    profileAssistant?.id,
  ]);

  const loadCatalog = useCallback(async () => {
    const version = ++catalogVersion.current;
    setCatalogLoading(true);
    setCatalogFailed(false);
    const results = await Promise.allSettled([
      window.pal.tools.settings({ projectId: null }),
      window.pal.executors.list("independent").then(unwrapHostResult),
    ]);
    if (version !== catalogVersion.current) return;
    const [tools, executors] = results;
    if (tools.status === "fulfilled") setToolSnapshot(tools.value);
    if (executors.status === "fulfilled") setExecutorCatalog(executors.value);
    setCatalogFailed(results.some((result) => result.status === "rejected"));
    for (const result of results)
      if (result.status === "rejected")
        console.warn("Assistant options unavailable", result.reason);
    setCatalogLoading(false);
  }, []);
  useEffect(() => {
    if (dialogs.settingsOpen || profileOpen) void loadCatalog();
    return () => {
      catalogVersion.current++;
    };
  }, [dialogs.settingsOpen, profileOpen, loadCatalog, projectId]);
  useEffect(() => {
    historyVersion.current++;
    setHistory([]);
    setHistoryLoading(false);
    setHistoryFailed(false);
  }, [active?.id]);

  const models = useMemo(() => {
    const entries: {
      option: ChatModelOption;
      selection: ModelSelection;
      profile: ModelProfile;
    }[] = [];
    for (const profile of profiles.filter(
      (item) => item.enabled && item.purpose !== "embedding",
    )) {
      for (const model of new Set(
        [profile.defaultModel, ...profile.models].filter(Boolean),
      )) {
        entries.push({
          option: {
            id: modelKey(profile.id, model),
            label:
              profile.modelConfigurations?.[model]?.alias ||
              profile.modelCatalog?.[model]?.name ||
              model,
            provider: profile.name,
          },
          selection: {
            profileId: profile.id,
            model,
            reasoningEffort:
              profile.modelConfigurations?.[model]?.defaultReasoningEffort ??
              profile.modelCatalog?.[model]?.defaultReasoningEffort ??
              "default",
          },
          profile,
        });
      }
    }
    return entries;
  }, [profiles]);
  const selectedModelKey = selection
    ? modelKey(selection.profileId, selection.model)
    : INHERIT_MODEL;
  const selectedModel = models.find(
    (entry) => entry.option.id === selectedModelKey,
  );
  const modelOptions: ChatModelOption[] = [
    {
      id: INHERIT_MODEL,
      label: t("inheritModel"),
      provider: "",
      icon: <Bot size={16} />,
    },
    ...models.map((entry) => entry.option),
  ];
  if (selection && !selectedModel)
    modelOptions.push({
      id: selectedModelKey,
      label: selection.model,
      provider: t("noModels"),
      disabled: true,
    });
  const reasoningEfforts = selection
    ? [
        ...new Set<ReasoningEffort>([
          "default",
          ...(selectedModel?.profile.modelConfigurations?.[selection.model]
            ?.reasoningEfforts ??
            selectedModel?.profile.modelCatalog?.[selection.model]
              ?.reasoningEfforts ??
            []),
          selection.reasoningEffort,
        ]),
      ]
    : [];

  const toolOptions: ChoiceOption[] = (toolSnapshot?.tools ?? []).map(
    (tool) => ({
      value: tool.definition.id,
      label: localizeMetadata(tool.definition, i18n.language).title,
      disabled: !tool.enabled,
    }),
  );
  for (const id of toolIds)
    if (!toolOptions.some((option) => option.value === id))
      toolOptions.push({
        value: id,
        label: t("unavailableTool"),
        disabled: true,
      });
  const ownExecutor = (
    profileOpen ? profileAssistant : dialogs.editingAssistant
  )?.executor;
  const childOptions: ChoiceOption[] = (executorCatalog?.items ?? [])
    .filter(
      (entry) =>
        entry.kind === "agent" &&
        (!ownExecutor ||
          referenceKey(entry.reference) !== referenceKey(ownExecutor)),
    )
    .map((entry) => ({
      value: referenceKey(entry.reference),
      label: entry.name,
    }));
  for (const reference of childReferences)
    if (
      !childOptions.some((option) => option.value === referenceKey(reference))
    ) {
      const previous = executorCatalog?.items.find(
        (entry) => referenceKey(entry.reference) === referenceKey(reference),
      );
      childOptions.push({
        value: referenceKey(reference),
        label: previous
          ? `${previous.name} · ${t("unavailableAgent")}`
          : t("unavailableAgent"),
        disabled: true,
      });
    }
  const knownReferences = new Map(
    (executorCatalog?.items ?? []).map((entry) => [
      referenceKey(entry.reference),
      entry.reference,
    ]),
  );
  for (const reference of childReferences)
    knownReferences.set(referenceKey(reference), reference);

  const loadHistory = useCallback(async () => {
    const id = activeId.current;
    if (!id) return;
    const version = ++historyVersion.current;
    setHistoryLoading(true);
    setHistoryFailed(false);
    try {
      const entries = unwrapHostResult(
        await window.pal.assistants.conversations(id),
      );
      if (version === historyVersion.current && activeId.current === id)
        setHistory(
          entries.filter(
            (entry) =>
              entry.assistant?.id === id &&
              entry.assistant.kind === "chat" &&
              !entry.hidden &&
              !entry.deletedAt,
          ),
        );
    } catch (cause) {
      if (version === historyVersion.current) setHistoryFailed(true);
      console.warn("Assistant history unavailable", cause);
    } finally {
      if (version === historyVersion.current) setHistoryLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!active?.id) return;
    void loadHistory();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        void loadHistory();
      }, 100);
    };
    const stop = window.pal.assistants.onChanged(() => {
      refresh();
    });
    const stopConversations = window.pal.conversations.onChanged(refresh);
    return () => {
      historyVersion.current++;
      clearTimeout(timer);
      stop();
      stopConversations();
    };
  }, [active?.id, loadHistory]);
  const openSettings = useCallback(
    (assistant = active) => {
      if (assistant) openProfile("general", assistant);
    },
    [active, openProfile],
  );
  const openMemory = useCallback(
    (assistant = active) => {
      if (assistant) openProfile("memory", assistant);
    },
    [active, openProfile],
  );
  const historyItems: MenuItem[] = historyLoading
    ? [{ label: t("loading"), disabled: true }]
    : historyFailed
      ? [
          {
            label: t("historyFailed"),
            onSelect: () => {
              void loadHistory();
            },
          },
        ]
      : history.length
        ? history.map((entry) => ({
            label: entry.title || t("newChat"),
            onSelect: () => {
              void Promise.resolve(onOpenConversation?.(entry)).catch(
                reportOperationError,
              );
            },
          }))
        : [{ label: t("noHistory"), disabled: true }];
  const historyMenu = (
    <Tooltip content={t("history")} open={historyOpen ? false : undefined}>
      <span>
        <Menu
          label={t("history")}
          triggerContent={
            <>
              <History size={14} />
              <span>{t("historyShort")}</span>
            </>
          }
          size="compact"
          disabled={!active}
          items={historyItems}
          onOpenChange={(open) => {
            setHistoryOpen(open);
            if (open) void loadHistory();
          }}
        />
      </span>
    </Tooltip>
  );
  const header = (
    <div className="assistant-controls">
      {onToggleOverview && (
        <Button
          variant="quiet"
          size="small"
          aria-pressed={overviewOpen ?? false}
          onClick={onToggleOverview}
        >
          <PanelRight size={14} />
          {t("overview")}
        </Button>
      )}
      <Button
        variant="quiet"
        size="small"
        aria-label={t("profile")}
        disabled={!active}
        onClick={() => openProfile()}
      >
        <Bot size={14} />
        {t("profileShort")}
      </Button>
      <Button
        variant="quiet"
        size="small"
        className="assistant-secondary-action"
        disabled={!active}
        onClick={() =>
          onOpenWorkspace ? onOpenWorkspace() : openProfile("workspace")
        }
      >
        <Folder size={14} />
        {t("workspace")}
      </Button>
    </div>
  );
  const modelControl = (
    <div className="assistant-default-controls">
      <ModelSelect
        label={t("defaultModel")}
        models={modelOptions}
        value={selectedModelKey}
        placeholder={t("modelSearch")}
        emptyText={t("noModels")}
        disabled={assistants.busy}
        onValueChange={(value) =>
          setSelection(
            value === INHERIT_MODEL
              ? null
              : (models.find((entry) => entry.option.id === value)?.selection ??
                  selection),
          )
        }
      />
      {selection && reasoningEfforts.length > 1 && (
        <div className="assistant-default-field">
          <span>{t("reasoning")}</span>
          <Select
            label={t("reasoning")}
            value={selection.reasoningEffort}
            onValueChange={(value) => {
              if (reasoningEfforts.includes(value as ReasoningEffort))
                setSelection(
                  (current) =>
                    current && {
                      ...current,
                      reasoningEffort: value as ReasoningEffort,
                    },
                );
            }}
            options={reasoningEfforts.map((value) => ({
              value,
              label: t(`reasoning_${value}`),
            }))}
            disabled={assistants.busy}
          />
        </div>
      )}
    </div>
  );
  const toolsControl = (
    <div className="assistant-default-controls">
      <div className="assistant-default-field">
        <span>{t("tools")}</span>
        <Select
          label={t("tools")}
          value={toolMode}
          onValueChange={(value) => {
            if (value === "inherit" || value === "custom") setToolMode(value);
          }}
          disabled={assistants.busy}
          options={[
            { value: "inherit", label: t("inheritTools") },
            { value: "custom", label: t("chooseTools") },
          ]}
        />
      </div>
      {toolMode === "custom" && (
        <MultiSelect
          size="small"
          label={t("allowedTools")}
          options={toolOptions}
          value={toolIds}
          onValueChange={setToolIds}
          placeholder={catalogLoading ? t("loading") : t("toolSearch")}
          emptyText={t("noTools")}
          disabled={assistants.busy || catalogLoading}
        />
      )}
    </div>
  );
  const childrenControl = (
    <div className="assistant-default-controls">
      <MultiSelect
        size="small"
        label={t("childAgents")}
        options={childOptions}
        value={childReferences.map(referenceKey)}
        onValueChange={(values) =>
          setChildReferences(
            values.flatMap((value) => knownReferences.get(value) ?? []),
          )
        }
        placeholder={catalogLoading ? t("loading") : t("childSearch")}
        emptyText={t("noChildAgents")}
        disabled={assistants.busy || catalogLoading}
      />
      {catalogFailed && (
        <DialogNotice tone="error">
          <span>{t("catalogFailed")}</span>
          <Button
            variant="quiet"
            size="small"
            disabled={catalogLoading}
            onClick={() => {
              void loadCatalog();
            }}
          >
            {t("reload")}
          </Button>
        </DialogNotice>
      )}
    </div>
  );
  const dialogContent = (
    <AssistantDialogs
      controller={dialogs}
      settingsExtras={{
        selection,
        tools: toolMode === "inherit" ? "inherit" : toolIds,
        childAgents: childReferences,
      }}
      modelControl={modelControl}
      toolsControl={toolsControl}
      childrenControl={childrenControl}
    />
  );

  const saveProfileExtras = async (
    patch: Parameters<AssistantsController["update"]>[0],
  ) => {
    if (profileSaving) return;
    setProfileSaving(true);
    setProfileFailed(false);
    try {
      await assistants.update(patch);
    } catch {
      setProfileFailed(true);
    } finally {
      setProfileSaving(false);
    }
  };
  const profileSections = [
    { id: "general", label: t("profileShort"), icon: <Bot size={15} /> },
    { id: "memory", label: t("memoryShort"), icon: <Brain size={15} /> },
    { id: "subagents", label: t("childAgents"), icon: <Settings size={15} /> },
    { id: "tools", label: t("tools"), icon: <Wrench size={15} /> },
    {
      id: "tasks",
      label: t("tasks"),
      icon: <ListTodo size={15} />,
      count: taskList.items.length,
    },
    { id: "workspace", label: t("workspace"), icon: <Folder size={15} /> },
  ];
  const profile =
    profileOpen && profileAssistant ? (
      <AssistantProfileLayout
        contentWidth={profileSection === "memory" ? 1100 : undefined}
        name={profileAssistant.name}
        sections={profileSections}
        activeSection={profileSection}
        onSectionChange={(id) => {
          setProfileSection(id as AssistantProfileSectionId);
          setProfileFailed(false);
        }}
        onBack={closeProfile}
        labels={{
          title: t("profile"),
          navigation: t("profileSections"),
          back: t("backToChat"),
        }}
      >
        {profileSection === "general" ? (
          <AssistantProfileForm
            key={profileAssistant.id}
            value={profileValue}
            busy={assistants.busy}
            modelControl={modelControl}
            onSave={async (value) => {
              await assistants.update({
                ...value,
                id: profileAssistant.id,
                selection,
              });
            }}
            labels={{
              name: t("name"),
              prompt: t("prompt"),
              memoryEnabled: t("memoryEnabled"),
              save: t("save"),
              saveFailed: t("settingsSaveFailed"),
            }}
          />
        ) : profileSection === "memory" ? (
          <AssistantMemoryPage
            key={profileAssistant.id}
            assistant={profileAssistant}
            assistants={assistants}
            profiles={profiles}
            onOpenConversation={async (conversation) => {
              closeProfile();
              await onOpenConversation?.(conversation);
            }}
          />
        ) : profileSection === "tasks" ? (
          <AssistantTasksPage
            key={profileAssistant.id}
            assistant={profileAssistant}
            profiles={profiles}
            tasks={taskList}
            originSessionId={
              profileAssistant.id === active?.id ? sessionId : undefined
            }
          />
        ) : profileSection === "workspace" ? (
          <div className="assistant-workspace-page">
            <span className="assistant-workspace-icon">
              <Folder size={26} />
            </span>
            <Button
              size="small"
              onClick={onOpenWorkspace}
              disabled={!onOpenWorkspace}
            >
              {t("openWorkspace")}
            </Button>
          </div>
        ) : (
          <div className="assistant-profile-options">
            {profileSection === "tools" ? toolsControl : childrenControl}
            {profileFailed && (
              <DialogNotice tone="error">
                {t("settingsSaveFailed")}
              </DialogNotice>
            )}
            <div className="assistant-page-toolbar">
              <Button
                size="small"
                loading={profileSaving}
                disabled={assistants.busy || profileSaving || catalogLoading}
                onClick={() => {
                  void saveProfileExtras({
                    id: profileAssistant.id,
                    ...(profileSection === "tools"
                      ? { tools: toolMode === "inherit" ? "inherit" : toolIds }
                      : { childAgents: childReferences }),
                  });
                }}
              >
                {t("save")}
              </Button>
            </div>
          </div>
        )}
      </AssistantProfileLayout>
    ) : null;
  const welcomeActions = (
    <div className="assistant-welcome-actions">
      <Button
        variant="quiet"
        size="small"
        onClick={() => openProfile()}
        disabled={!active}
      >
        <Bot size={14} />
        {t("profileShort")}
      </Button>
      <Button
        variant="quiet"
        size="small"
        onClick={() =>
          onOpenWorkspace ? onOpenWorkspace() : openProfile("workspace")
        }
        disabled={!active}
      >
        <Folder size={14} />
        {t("workspace")}
      </Button>
      <Button
        variant="quiet"
        size="small"
        onClick={() => openProfile("tasks")}
        disabled={!active}
      >
        <ListTodo size={14} />
        {t("tasks")}
      </Button>
      <Button
        variant="quiet"
        size="small"
        onClick={() => openMemory()}
        disabled={!active}
      >
        <Brain size={14} />
        {t("memoryShort")}
      </Button>
    </div>
  );
  const overview = active ? (
    <AssistantOverviewPanel
      title={t("overview")}
      actions={
        onToggleOverview ? (
          <Tooltip content={t("hideOverview")}>
            <IconButton
              variant="quiet"
              size="icon"
              aria-label={t("hideOverview")}
              onClick={onToggleOverview}
            >
              <X size={14} />
            </IconButton>
          </Tooltip>
        ) : undefined
      }
      footer={
        <div className="assistant-overview-shortcuts">
          <Button variant="quiet" size="small" onClick={() => openMemory()}>
            <Brain size={14} />
            {t("memoryShort")}
          </Button>
          <Button
            variant="quiet"
            size="small"
            onClick={() =>
              onOpenWorkspace ? onOpenWorkspace() : openProfile("workspace")
            }
          >
            <Folder size={14} />
            {t("workspace")}
          </Button>
        </div>
      }
    >
      <div className="assistant-overview-identity">
        <span className="mu-assistant-avatar">
          <Bot size={21} />
        </span>
        <strong>{active.name}</strong>
        <Button variant="quiet" size="small" onClick={() => openProfile()}>
          {t("profileShort")}
        </Button>
      </div>
      <section className="assistant-overview-section">
        <div className="assistant-overview-section-heading">
          <h3>{t("recentChats")}</h3>
          <div className="assistant-overview-history">{historyMenu}</div>
        </div>
        {historyFailed ? (
          <Button
            variant="quiet"
            size="small"
            onClick={() => {
              void loadHistory();
            }}
          >
            {t("retry")}
          </Button>
        ) : (
          history.slice(0, 5).map((entry) => (
            <Button
              key={entry.id}
              variant="quiet"
              className="assistant-overview-row"
              onClick={() => {
                void Promise.resolve(onOpenConversation?.(entry)).catch(
                  reportOperationError,
                );
              }}
            >
              <History size={14} />
              <span>{entry.title || t("newChat")}</span>
            </Button>
          ))
        )}
        {!history.length && !historyFailed && (
          <span className="assistant-overview-empty">
            {historyLoading ? t("loading") : t("noHistory")}
          </span>
        )}
      </section>
      <section className="assistant-overview-section">
        <div className="assistant-overview-section-heading">
          <h3>{t("tasks")}</h3>
          <Button
            variant="quiet"
            size="small"
            onClick={() => openProfile("tasks")}
          >
            {t("viewAll")}
          </Button>
        </div>
        {taskList.failed ? (
          <Button
            variant="quiet"
            size="small"
            onClick={() => {
              void taskList.refresh();
            }}
          >
            {t("retry")}
          </Button>
        ) : (
          taskList.items.slice(0, 4).map((task) => (
            <Button
              key={task.id}
              variant="quiet"
              className="assistant-overview-row"
              onClick={() => openProfile("tasks")}
            >
              <Clock size={14} />
              <span>{task.title}</span>
              <small>{t(`taskStatus_${task.status}`)}</small>
            </Button>
          ))
        )}
        {!taskList.items.length && !taskList.failed && (
          <span className="assistant-overview-empty">
            {taskList.loading ? t("loading") : t("noTasks")}
          </span>
        )}
      </section>
    </AssistantOverviewPanel>
  ) : null;

  return {
    header,
    dialogs: dialogContent,
    profile,
    profileOpen,
    profileSection,
    openProfile,
    closeProfile,
    welcomeActions,
    overview,
    history,
    historyLoading,
    historyFailed,
    refreshHistory: loadHistory,
    openCreate: dialogs.openCreate,
    openSettings,
    openMemory,
    editingAssistant: dialogs.editingAssistant,
  };
}

export type AssistantControlsController = ReturnType<
  typeof useAssistantControls
>;
