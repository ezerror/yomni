import React, { useEffect, useRef, useState } from "react";
import type {
  ConversationExecutorCatalog,
  ModelSelection,
  PluginHostWorkbenchProps,
  PluginSurfaceSnapshot,
} from "@anypal/contracts";
import {
  Button,
  CatalogCard,
  CollectionState,
  CollectionToolbar,
  Dialog,
  DialogNotice,
  IconButton,
  Input,
  ManagementWorkspace,
  Menu,
  Select,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
} from "@anypal/ui";
import {
  ArrowLeft,
  Clock3,
  EllipsisVertical,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Waypoints,
} from "@anypal/ui/icons";
import type { WorkflowContextMode, WorkflowGraph } from "../src/graph";
import { normalizeGraph, validateContextMode } from "../src/graph";
import {
  normalizeWorkflowNodeSelections,
  resolveWorkflowNodeSelection,
} from "../src/model-selection";
import type { FlowRecord, WorkflowDefinition } from "../src/store";
import { WorkflowCanvas, type WorkflowModelOption } from "./canvas";
import {
  workflowEffort,
  workflowError,
  workflowStatus,
  workflowText,
} from "./i18n";
import { useWorkflowSnapshot } from "./use-workflow-snapshot";
import { WorkflowTheme } from "./workflow-theme";
import css from "./workbench.css";
import {
  FOLLOW_CLI_VALUE,
  workflowNativeValue,
  workflowNativeLabel,
} from "./model-options";

export interface WorkflowWorkbenchData {
  workflows: WorkflowDefinition[];
  flows: FlowRecord[];
  models: WorkflowModelOption[];
  executors: ConversationExecutorCatalog;
  selectedWorkflowId?: string;
  currentProjectId?: string;
  canCreate?: boolean;
}
type Editor = {
  workflowId?: string;
  graph: WorkflowGraph;
  contextMode: WorkflowContextMode;
  selection: ModelSelection;
};

export function newWorkflowGraph(locale: string): WorkflowGraph {
  const t = workflowText(locale);
  return {
    title: "",
    nodes: [
      {
        id: "manual-trigger",
        kind: "trigger",
        trigger: { type: "manual" },
        label: t("Manual trigger", "手动触发"),
        prompt: "",
        description: "",
        position: { x: 32, y: 100 },
      },
      {
        id: "task-1",
        kind: "agent",
        label: t("Agent task", "Agent 任务"),
        prompt: "",
        description: "",
        position: { x: 352, y: 100 },
      },
    ],
    edges: [{ source: "manual-trigger", target: "task-1", delayMs: 0 }],
  };
}

export default function WorkflowWorkbench({
  api,
  snapshot: initial,
  active,
  overlayRoot,
}: PluginHostWorkbenchProps) {
  const { snapshot, failed, accept } = useWorkflowSnapshot(
    api,
    initial,
    active,
  );
  const data = snapshot.view.data as WorkflowWorkbenchData | undefined;
  const locale = snapshot.locale;
  const t = workflowText(locale);
  const [tab, setTab] = useState("workflows");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<Editor>();
  const [dirty, setDirty] = useState(false);
  const [selectedRun, setSelectedRun] = useState<string>();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState<WorkflowDefinition>();
  const [discard, setDiscard] = useState(false);
  const selectedResource = useRef<string | undefined>(undefined);
  const createButton = useRef<HTMLButtonElement>(null);
  const workflows = data?.workflows ?? [];
  const flows = data?.flows ?? [];
  const models = data?.models ?? [];
  const validSelection = (value: ModelSelection) => {
    const selected = models.find((item) => item.profileId === value.profileId);
    if (selected?.cliReasoningOptions !== undefined)
      return (
        selected.models.includes(value.model) &&
        (value.cliReasoning === undefined ||
          (selected.cliReasoningOptions[value.model] ?? []).some(
            (option) => option.id === value.cliReasoning,
          ))
      );
    return (
      !!selected?.models.includes(value.model) &&
      !!selected.efforts?.[value.model]?.length &&
      selected.efforts[value.model].includes(value.reasoningEffort)
    );
  };
  const run = flows.find((item) => item.id === selectedRun);
  const current = workflows.find((item) => item.id === editor?.workflowId);
  const open = (item: WorkflowDefinition) => {
    let selection = { ...item.selection };
    try {
      selection = resolveWorkflowNodeSelection(selection, {}, models);
    } catch {
      /* Keep unavailable model identities visible. */
    }
    setEditor({
      workflowId: item.id,
      graph: structuredClone(item.graph),
      contextMode: item.contextMode,
      selection,
    });
    setDirty(
      selection.profileId !== item.selection.profileId ||
        selection.model !== item.selection.model ||
        selection.reasoningEffort !== item.selection.reasoningEffort ||
        selection.cliReasoning !== item.selection.cliReasoning,
    );
    setSelectedRun(undefined);
    setError("");
  };
  useEffect(() => {
    if (
      data?.selectedWorkflowId &&
      data.selectedWorkflowId !== selectedResource.current
    ) {
      const item = data.workflows.find(
        (entry) => entry.id === data.selectedWorkflowId,
      );
      if (item) {
        selectedResource.current = item.id;
        open(item);
      }
    }
  }, [data?.selectedWorkflowId, data?.workflows]);
  const act = async (
    id: string,
    value?: unknown,
  ): Promise<PluginSurfaceSnapshot | undefined> => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await api.action(
        id,
        value === undefined ? undefined : JSON.stringify(value),
      );
      accept(next);
      return next;
    } catch (cause) {
      setError(workflowError(cause, locale));
      return;
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const create = () => {
    const profile = models.find((item) =>
      item.models.some(
        (model) =>
          item.cliReasoningOptions !== undefined ||
          item.efforts?.[model]?.length,
      ),
    );
    const model = profile?.models.find(
      (item) =>
        profile.cliReasoningOptions !== undefined ||
        profile.efforts?.[item]?.length,
    );
    const efforts = model ? profile?.efforts?.[model] : undefined;
    if (
      !profile ||
      !model ||
      (profile.cliReasoningOptions === undefined && !efforts?.length)
    ) {
      setError(
        t(
          "Choose an available model configuration before creating a workflow.",
          "请先配置可用模型，再创建工作流。",
        ),
      );
      return;
    }
    const preferred = profile.defaultEfforts?.[model];
    const initialSelection = resolveWorkflowNodeSelection(
      {
        profileId: profile.profileId,
        model,
        reasoningEffort:
          preferred && efforts?.includes(preferred)
            ? preferred
            : (efforts?.[0] ?? "none"),
      },
      {},
      models,
    );
    setEditor({
      graph: newWorkflowGraph(locale),
      contextMode: "handoff",
      selection: initialSelection,
    });
    setDirty(true);
    setError("");
    setSelectedRun(undefined);
  };
  const change = (patch: Partial<Editor>) => {
    setEditor((current) => (current ? { ...current, ...patch } : current));
    setDirty(true);
    setError("");
  };
  const changeModel = (selection: ModelSelection) => {
    if (!editor) return;
    try {
      const next = resolveWorkflowNodeSelection(selection, {}, models);
      change({
        selection: next,
        graph: normalizeWorkflowNodeSelections(
          editor.graph,
          next,
          models,
          editor.contextMode,
        ),
      });
    } catch (cause) {
      change({ selection });
      setError(workflowError(cause, locale));
    }
  };
  const save = async () => {
    if (!editor) return;
    if (!validSelection(editor.selection)) {
      setError(
        t(
          "Choose an available model configuration, model and reasoning effort before saving.",
          "请先选择可用的模型配置、模型和思考等级后保存。",
        ),
      );
      return;
    }
    if (!editor.graph.title.trim()) {
      setError(
        t("Enter a workflow name before saving.", "请填写工作流名称后保存。"),
      );
      return;
    }
    try {
      normalizeGraph(editor.graph);
      validateContextMode(editor.graph, editor.contextMode);
    } catch (cause) {
      setError(workflowError(cause, locale));
      return;
    }
    const next = await act(
      editor.workflowId ? "updateWorkflow" : "createWorkflow",
      {
        ...(editor.workflowId ? { workflowId: editor.workflowId } : {}),
        title: editor.graph.title,
        graph: editor.graph,
        contextMode: editor.contextMode,
        selection: editor.selection,
      },
    );
    if (next) {
      const latest = next.view.data as WorkflowWorkbenchData;
      const saved = latest.workflows.find((item) =>
        editor.workflowId
          ? item.id === editor.workflowId
          : !workflows.some((previous) => previous.id === item.id),
      );
      if (saved) open(saved);
      else setDirty(false);
    }
  };
  const start = async (item: WorkflowDefinition) => {
    if (!validSelection(item.selection)) {
      open(item);
      setError(
        t(
          "Choose an available model configuration and save before running.",
          "请选择可用的模型配置并保存后执行。",
        ),
      );
      return;
    }
    const next = await act("runWorkflow", { workflowId: item.id });
    if (!next) return;
    const updated = (next.view.data as WorkflowWorkbenchData).workflows.find(
      (entry) => entry.id === item.id,
    );
    if (updated?.lastFlowId) setSelectedRun(updated.lastFlowId);
  };
  const back = () => {
    if (dirty) {
      setDiscard(true);
      return;
    }
    setEditor(undefined);
    setSelectedRun(undefined);
    setError("");
    requestAnimationFrame(() =>
      createButton.current?.focus({ preventScroll: true }),
    );
  };
  const matches = (text: string) =>
    text.toLowerCase().includes(query.trim().toLowerCase());
  const records = workflows.filter((item) => matches(item.title));
  const runRecords = flows
    .filter(
      (item) =>
        item.taskId &&
        (!editor || item.taskId === editor.workflowId) &&
        matches(item.graph.title),
    )
    .slice()
    .reverse();
  const profile = models.find(
    (item) => item.profileId === editor?.selection.profileId,
  );
  const running = (workflowId: string) =>
    flows.some(
      (item) => item.taskId === workflowId && item.status === "running",
    );
  return (
    <WorkflowTheme
      snapshot={snapshot}
      overlayRoot={overlayRoot}
      className="pal-wf-workbench"
    >
      <style>{css}</style>
      <ManagementWorkspace
        variant="collection"
        title={t("Workflows", "工作流")}
        actions={
          !editor && !selectedRun ? (
            <>
              <Tooltip content={t("Refresh workflows", "刷新工作流")}>
                <IconButton
                  variant="quiet"
                  aria-label={t("Refresh workflows", "刷新工作流")}
                  disabled={busy}
                  onClick={() => void act("refresh")}
                >
                  <RefreshCw size={15} />
                </IconButton>
              </Tooltip>
              {tab === "workflows" && (
                <Button
                  ref={createButton}
                  variant="outline"
                  disabled={busy || data?.canCreate === false}
                  onClick={create}
                >
                  <Plus size={15} />
                  {t("New workflow", "新建工作流")}
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {(error || failed || (editor && !validSelection(editor.selection))) && (
          <DialogNotice tone="error">
            {error ||
              (editor && !validSelection(editor.selection)
                ? t(
                    "Choose an available model configuration, model and reasoning effort.",
                    "请选择可用的模型配置、模型和思考等级。",
                  )
                : undefined) ||
              t(
                "Workflows could not be loaded. Refresh and try again.",
                "无法加载工作流，请刷新后重试。",
              )}
          </DialogNotice>
        )}
        {editor || selectedRun ? (
          <div className="pal-wf-detail-toolbar">
            <Button
              variant="quiet"
              disabled={busy}
              onClick={selectedRun ? () => setSelectedRun(undefined) : back}
            >
              <ArrowLeft size={15} />
              {selectedRun && editor
                ? t("Back to workflow", "返回工作流")
                : t("Back to workflows", "返回工作流列表")}
            </Button>
            {selectedRun && (
              <span className={`pal-wf-run-status pal-wf-run-${run?.status}`}>
                {run
                  ? workflowStatus(run.status, locale)
                  : t("Run unavailable", "运行记录不可用")}
              </span>
            )}
          </div>
        ) : (
          <>
            <Tabs
              variant="underline"
              size="small"
              value={tab}
              onValueChange={(value) => {
                setTab(value);
                setQuery("");
              }}
            >
              <TabsList aria-label={t("Workflow views", "工作流视图")}>
                <TabsTrigger value="workflows" count={workflows.length}>
                  {t("Workflows", "工作流")}
                </TabsTrigger>
                <TabsTrigger
                  value="runs"
                  count={flows.filter((item) => item.taskId).length}
                >
                  {t("Runs", "运行记录")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <CollectionToolbar
              layout="split"
              search={
                <Input
                  label={t("Search workflows", "搜索工作流")}
                  hideLabel
                  leftIcon={<Search size={15} />}
                  placeholder={t("Search workflows", "搜索工作流")}
                  value={query}
                  onChange={setQuery}
                />
              }
            />
          </>
        )}
        {selectedRun ? (
          run ? (
            <section className="pal-wf-run-detail">
              <div className="pal-wf-detail-heading">
                <div>
                  <h2>{run.graph.title || t("Workflow run", "工作流运行")}</h2>
                  <time>{new Date(run.createdAt).toLocaleString(locale)}</time>
                </div>
                <div className="pal-wf-actions">
                  {run.status === "running" && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => void act("stop", { flowId: run.id })}
                    >
                      {t("Stop run", "停止运行")}
                    </Button>
                  )}
                  {run.status === "failed" && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => void act("resume", { flowId: run.id })}
                    >
                      {t("Resume failed node", "续跑失败节点")}
                    </Button>
                  )}
                </div>
              </div>
              <WorkflowCanvas
                key={run.id}
                graph={run.graph}
                models={models}
                executors={data?.executors}
                selection={run.selection}
                contextMode={run.contextMode}
                locale={locale}
                states={run.nodes}
                editable={false}
                viewportHeight={420}
                onOpenConversation={(id) =>
                  void api
                    .openConversation(id)
                    .catch((cause) => setError(workflowError(cause, locale)))
                }
              />
            </section>
          ) : (
            <CollectionState
              title={t("This run is no longer available", "此运行记录已不可用")}
              action={
                <Button onClick={() => setSelectedRun(undefined)}>
                  {t("Go back", "返回")}
                </Button>
              }
            />
          )
        ) : editor ? (
          <>
            <section
              className="pal-wf-definition-settings"
              aria-label={t("Workflow settings", "工作流设置")}
            >
              <Input
                label={t("Workflow name", "工作流名称")}
                value={editor.graph.title}
                onChange={(title) =>
                  change({ graph: { ...editor.graph, title } })
                }
              />
              <label className="pal-wf-field">
                <span>{t("Context", "上下文")}</span>
                <Select
                  label={t("Workflow context", "工作流上下文")}
                  value={editor.contextMode}
                  options={[
                    {
                      value: "handoff",
                      label: t("Pass predecessor results", "交接前置结果"),
                    },
                    {
                      value: "none",
                      label: t("Independent conversations", "独立会话"),
                    },
                    {
                      value: "shared",
                      label: t("Shared conversation", "共享会话"),
                    },
                  ]}
                  onValueChange={(value) => {
                    const contextMode = value as WorkflowContextMode;
                    change({ contextMode });
                    try {
                      validateContextMode(editor.graph, contextMode);
                    } catch (cause) {
                      setError(workflowError(cause, locale));
                    }
                  }}
                />
              </label>
              <label className="pal-wf-field">
                <span>{t("Model configuration", "模型配置")}</span>
                <Select
                  label={t("Workflow model configuration", "工作流模型配置")}
                  value={editor.selection.profileId || undefined}
                  placeholder={t("Choose configuration", "选择配置")}
                  options={[
                    ...models.map((item) => ({
                      value: item.profileId,
                      label: item.name,
                    })),
                    ...(editor.selection.profileId && !profile
                      ? [
                          {
                            value: editor.selection.profileId,
                            label: t("Configuration unavailable", "配置不可用"),
                            disabled: true,
                          },
                        ]
                      : []),
                  ]}
                  onValueChange={(profileId) => {
                    const selected = models.find(
                      (item) => item.profileId === profileId,
                    );
                    const model = selected?.models[0] ?? "";
                    changeModel({ ...editor.selection, profileId, model });
                  }}
                />
              </label>
              <label className="pal-wf-field">
                <span>{t("Model", "模型")}</span>
                <Select
                  label={t("Workflow model", "工作流模型")}
                  value={editor.selection.model || undefined}
                  placeholder={t("Choose model", "选择模型")}
                  disabled={!profile}
                  options={[
                    ...(profile?.models ?? []).map((item) => ({
                      value: item,
                      label: item,
                    })),
                    ...(editor.selection.model &&
                    !profile?.models.includes(editor.selection.model)
                      ? [
                          {
                            value: editor.selection.model,
                            label: t("Model unavailable", "模型不可用"),
                            disabled: true,
                          },
                        ]
                      : []),
                  ]}
                  onValueChange={(model) =>
                    changeModel({ ...editor.selection, model })
                  }
                />
              </label>
              <label className="pal-wf-field">
                <span>{t("Reasoning effort", "思考等级")}</span>
                {profile?.cliReasoningOptions !== undefined ? (
                  <Select
                    label={t("Workflow reasoning effort", "工作流思考等级")}
                    value={workflowNativeValue(editor.selection.cliReasoning)}
                    options={[
                      {
                        value: FOLLOW_CLI_VALUE,
                        label: workflowNativeLabel(undefined, [], locale),
                      },
                      ...(
                        profile.cliReasoningOptions[editor.selection.model] ??
                        []
                      ).map((option) => ({
                        value: workflowNativeValue(option.id),
                        label: option.label,
                      })),
                    ]}
                    onValueChange={(value) => {
                      const { cliReasoning: _previous, ...selection } =
                        editor.selection;
                      const id = (
                        profile.cliReasoningOptions?.[editor.selection.model] ??
                        []
                      ).find(
                        (option) => workflowNativeValue(option.id) === value,
                      )?.id;
                      change({
                        selection: {
                          ...selection,
                          ...(id !== undefined ? { cliReasoning: id } : {}),
                        },
                      });
                    }}
                  />
                ) : (
                  <Select
                    label={t("Workflow reasoning effort", "工作流思考等级")}
                    value={editor.selection.reasoningEffort}
                    options={[
                      ...(profile?.efforts?.[editor.selection.model] ?? []).map(
                        (item) => ({
                          value: item,
                          label: workflowEffort(item, locale),
                        }),
                      ),
                      ...(editor.selection.reasoningEffort &&
                      !(
                        profile?.efforts?.[editor.selection.model] ?? []
                      ).includes(editor.selection.reasoningEffort)
                        ? [
                            {
                              value: editor.selection.reasoningEffort,
                              label: t("Effort unavailable", "思考等级不可用"),
                              disabled: true,
                            },
                          ]
                        : []),
                    ]}
                    onValueChange={(reasoningEffort) =>
                      change({
                        selection: {
                          ...editor.selection,
                          reasoningEffort:
                            reasoningEffort as ModelSelection["reasoningEffort"],
                        },
                      })
                    }
                  />
                )}
              </label>
            </section>
            <WorkflowCanvas
              key={editor.workflowId || "new"}
              graph={editor.graph}
              models={models}
              executors={data?.executors}
              selection={editor.selection}
              contextMode={editor.contextMode}
              locale={locale}
              editable={!busy}
              viewportHeight={420}
              onChange={(graph) => change({ graph })}
            />
            <div className="pal-wf-save-toolbar">
              <span role="status">
                {dirty
                  ? t("Unsaved changes", "有未保存的修改")
                  : t("Saved", "已保存")}
              </span>
              <div className="pal-wf-actions">
                {current && (
                  <Button
                    variant="outline"
                    disabled={
                      busy ||
                      dirty ||
                      !validSelection(editor.selection) ||
                      running(current.id)
                    }
                    onClick={() => void start(current)}
                  >
                    <Play size={14} />
                    {t("Run workflow", "执行工作流")}
                  </Button>
                )}
                <Button
                  variant="primary"
                  disabled={busy || !dirty || !validSelection(editor.selection)}
                  onClick={() => void save()}
                >
                  {busy
                    ? t("Saving…", "保存中…")
                    : t("Save workflow", "保存工作流")}
                </Button>
              </div>
            </div>
            {editor.workflowId && (
              <section className="pal-wf-history">
                <h2>{t("Runs", "运行记录")}</h2>
                <RunList
                  records={runRecords}
                  locale={locale}
                  onOpen={setSelectedRun}
                />
              </section>
            )}
          </>
        ) : tab === "runs" ? (
          <RunList
            records={runRecords}
            locale={locale}
            onOpen={setSelectedRun}
          />
        ) : records.length ? (
          <div className="pal-wf-definition-grid">
            {records.map((item) => {
              const latest = flows.find((flow) => flow.id === item.lastFlowId);
              return (
                <CatalogCard
                  key={item.id}
                  title={item.title}
                  icon={<Waypoints size={22} />}
                  onOpen={() => open(item)}
                  badge={<span>{t("Manual", "手动")}</span>}
                  metadata={
                    latest ? (
                      <span
                        className={`pal-wf-run-status pal-wf-run-${latest.status}`}
                      >
                        {workflowStatus(latest.status, locale)}
                      </span>
                    ) : (
                      t("Not run yet", "尚未运行")
                    )
                  }
                  action={
                    <div className="pal-wf-actions">
                      <Tooltip content={t("Run workflow", "执行工作流")}>
                        <IconButton
                          variant="quiet"
                          aria-label={`${t("Run", "执行")} ${item.title}`}
                          disabled={busy || running(item.id)}
                          onClick={() => void start(item)}
                        >
                          <Play size={15} />
                        </IconButton>
                      </Tooltip>
                      <Menu
                        size="compact"
                        label={`${item.title} ${t("actions", "操作")}`}
                        triggerContent={<EllipsisVertical size={15} />}
                        items={[
                          {
                            label: t("Edit workflow", "编辑工作流"),
                            onSelect: () => open(item),
                          },
                          {
                            label: t("Delete workflow", "删除工作流"),
                            icon: Trash2,
                            separatorBefore: true,
                            disabled: busy || running(item.id),
                            onSelect: () => setRemove(item),
                          },
                        ]}
                      />
                    </div>
                  }
                />
              );
            })}
          </div>
        ) : (
          <CollectionState
            fill
            variant="outlined"
            icon={<Waypoints size={28} />}
            title={
              query
                ? t("No workflows found", "没有找到工作流")
                : t("No workflows yet", "还没有工作流")
            }
            action={
              <Button
                variant="outline"
                disabled={busy}
                onClick={query ? () => setQuery("") : create}
              >
                {query
                  ? t("Clear search", "清除搜索")
                  : t("Create workflow", "创建工作流")}
              </Button>
            }
          />
        )}
      </ManagementWorkspace>
      <Dialog
        open={!!remove}
        onOpenChange={(value) => {
          if (!value) setRemove(undefined);
        }}
        size="compact"
        title={t("Delete workflow", "删除工作流")}
        description={t(
          "The workflow will be removed. Its run history will remain available.",
          "工作流将被删除，运行记录会保留。",
        )}
        footer={
          <>
            <Button variant="quiet" onClick={() => setRemove(undefined)}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void (async () => {
                  if (
                    remove &&
                    (await act("removeWorkflow", { workflowId: remove.id }))
                  )
                    setRemove(undefined);
                })()
              }
            >
              {t("Delete", "删除")}
            </Button>
          </>
        }
      >
        <p>{remove?.title}</p>
      </Dialog>
      <Dialog
        open={discard}
        onOpenChange={setDiscard}
        size="compact"
        title={t("Discard changes?", "放弃修改？")}
        description={t(
          "Your unsaved changes will be lost.",
          "尚未保存的修改将丢失。",
        )}
        footer={
          <>
            <Button variant="quiet" onClick={() => setDiscard(false)}>
              {t("Keep editing", "继续编辑")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setDiscard(false);
                setEditor(undefined);
                setDirty(false);
                setError("");
              }}
            >
              {t("Discard changes", "放弃修改")}
            </Button>
          </>
        }
      >
        <p>{editor?.graph.title || t("New workflow", "新建工作流")}</p>
      </Dialog>
    </WorkflowTheme>
  );
}

function RunList({
  records,
  locale,
  onOpen,
}: {
  records: FlowRecord[];
  locale: string;
  onOpen(id: string): void;
}) {
  const t = workflowText(locale);
  if (!records.length)
    return (
      <CollectionState
        title={t("No runs yet", "尚无运行记录")}
        icon={<Clock3 size={24} />}
      />
    );
  return (
    <div className="pal-wf-run-list">
      {records.map((item) => (
        <Button
          variant="quiet"
          key={item.id}
          className="pal-wf-run-row"
          onClick={() => onOpen(item.id)}
        >
          <span>
            <strong>
              {item.graph.title || t("Workflow run", "工作流运行")}
            </strong>
            <time>{new Date(item.createdAt).toLocaleString(locale)}</time>
          </span>
          <span className={`pal-wf-run-status pal-wf-run-${item.status}`}>
            {workflowStatus(item.status, locale)}
          </span>
        </Button>
      ))}
    </div>
  );
}
