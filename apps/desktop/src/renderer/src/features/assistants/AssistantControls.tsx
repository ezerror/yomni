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
  type ToolSettingsSnapshot,
} from "@anypal/contracts";
import {
  Button,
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
import { Bot, Brain, History, Settings } from "@anypal/ui/icons";
import { reportOperationError } from "../errors/operation-error-events";
import { AssistantDialogs, useAssistantDialogs } from "./AssistantDialogs";
import type { AssistantsController } from "./useAssistants";
import "./assistant-controls.css";

const INHERIT_MODEL = "inherit";
const referenceKey = (reference: ConversationExecutorRef) =>
  JSON.stringify([reference.source, reference.id]);
const modelKey = (profileId: string, model: string) =>
  JSON.stringify([profileId, model]);

export interface AssistantControlsProps {
  assistants: AssistantsController;
  active?: AssistantSummary | undefined;
  profiles: readonly ModelProfile[];
  projectId: string;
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
  onCreated,
  onOpenConversation,
}: AssistantControlsProps) {
  const { t, i18n } = useTranslation("assistants");
  const dialogs = useAssistantDialogs(
    assistants,
    onCreated ? { onCreated } : {},
  );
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
  const [history, setHistory] = useState<readonly ConversationSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const catalogVersion = useRef(0);
  const historyVersion = useRef(0);
  const activeId = useRef(active?.id);
  activeId.current = active?.id;

  useEffect(() => {
    if (!dialogs.settingsOpen) return;
    const saved = dialogs.editingAssistant;
    setSelection(saved?.selection ?? null);
    setToolMode(Array.isArray(saved?.tools) ? "custom" : "inherit");
    setToolIds(Array.isArray(saved?.tools) ? [...saved.tools] : []);
    setChildReferences(saved?.childAgents ?? []);
  }, [dialogs.settingsOpen, dialogs.editingAssistant]);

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
    if (dialogs.settingsOpen) void loadCatalog();
    return () => {
      catalogVersion.current++;
    };
  }, [dialogs.settingsOpen, loadCatalog, projectId]);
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
  const ownExecutor = dialogs.editingAssistant?.executor;
  const childOptions: ChoiceOption[] = (executorCatalog?.items ?? [])
    .filter(
      (entry) =>
        entry.kind !== "default" &&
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
    )
      childOptions.push({
        value: referenceKey(reference),
        label: t("unavailableAgent"),
        disabled: true,
      });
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
      reportOperationError(cause);
    } finally {
      if (version === historyVersion.current) setHistoryLoading(false);
    }
  }, []);
  const openSettings = useCallback(
    (assistant = active) => {
      if (assistant) dialogs.openSettings(assistant);
    },
    [active, dialogs.openSettings],
  );
  const openMemory = useCallback(
    (assistant = active) => {
      if (assistant) dialogs.openMemory(assistant);
    },
    [active, dialogs.openMemory],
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
  const header = (
    <div className="assistant-controls">
      <Tooltip content={t("history")} open={historyOpen ? false : undefined}>
        <span>
          <Menu
            label={t("history")}
            triggerContent={<History size={15} />}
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
      <Tooltip content={t("memory")}>
        <IconButton
          variant="quiet"
          size="icon"
          aria-label={t("memory")}
          disabled={!active}
          onClick={() => openMemory()}
        >
          <Brain size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip content={t("settings")}>
        <IconButton
          variant="quiet"
          size="icon"
          aria-label={t("settings")}
          disabled={!active}
          onClick={() => openSettings()}
        >
          <Settings size={15} />
        </IconButton>
      </Tooltip>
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

  return {
    header,
    dialogs: dialogContent,
    openCreate: dialogs.openCreate,
    openSettings,
    openMemory,
    editingAssistant: dialogs.editingAssistant,
  };
}

export type AssistantControlsController = ReturnType<
  typeof useAssistantControls
>;
