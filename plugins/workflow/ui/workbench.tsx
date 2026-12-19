import React, { useEffect, useRef, useState } from "react";
import type {
  ConversationExecutorCatalog,
  ModelSelection,
  PluginHostWorkbenchProps,
  PluginSurfaceSnapshot,
} from "@yomni/contracts";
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
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
} from "@yomni/ui";
import {
  ArrowLeft,
  Clock3,
  EllipsisVertical,
  Play,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Waypoints,
} from "@yomni/ui/icons";
import type { WorkflowGraph } from "../src/graph";
import { normalizeGraph } from "../src/graph";
import {
  normalizeWorkflowNodeSelections,
  resolveWorkflowNodeSelection,
} from "../src/model-selection";
import type { FlowRecord, WorkflowDefinition } from "../src/store";
import { WorkflowCanvas, type WorkflowModelOption } from "./canvas";
import { workflowError, workflowStatus, workflowText } from "./i18n";
import { useHostSurfaceSnapshot } from "@yomni/plugin-sdk/slot-react";
import { WorkflowTheme } from "./workflow-theme";
import { WorkflowThumbnail } from "./workflow-thumbnail";
import css from "./workbench.css";
import {
  WorkflowEventDialog,
  type WorkflowEventData,
} from "./event-trigger-dialog";

export interface WorkflowWorkbenchData extends WorkflowEventData {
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
  const { snapshot, failed, accept } = useHostSurfaceSnapshot(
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
  const [busyAction, setBusyAction] = useState<string>();
  const busy = busyAction !== undefined;
  const working = useRef(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState<WorkflowDefinition>();
  const [discard, setDiscard] = useState(false);
  const [nameDialog, setNameDialog] = useState<"create" | "rename">();
  const [name, setName] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [eventWorkflow, setEventWorkflow] = useState<string>();
  const selectedResource = useRef<string | undefined>(undefined);
  const createButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!nameDialog) return;
    const frame = requestAnimationFrame(() => nameInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [nameDialog]);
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
    setBusyAction(id);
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
      setBusyAction(undefined);
    }
  };
  const create = () => {
    setName("");
    setError("");
    setNameDialog("create");
  };
  const createNamed = (title: string) => {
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
      graph: { ...newWorkflowGraph(locale), title },
      selection: initialSelection,
    });
    setDirty(true);
    setError("");
    setSelectedRun(undefined);
    setNameDialog(undefined);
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
        graph: normalizeWorkflowNodeSelections(editor.graph, next, models),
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
  const searchLabel =
    tab === "runs"
      ? t("Search runs", "搜索运行记录")
      : t("Search workflows", "搜索工作流");
  const triggerByWorkflow = new Map(
    data?.eventTriggers?.map((trigger) => [trigger.workflowId, trigger]),
  );
  const flowsById = new Map(flows.map((flow) => [flow.id, flow]));
  const runRecords = flows
    .filter(
      (item) =>
        item.taskId &&
        (!editor || item.taskId === editor.workflowId) &&
        (editor || matches(item.graph.title)),
    )
    .slice()
    .reverse();
  const running = (workflowId: string) =>
    flows.some(
      (item) => item.taskId === workflowId && item.status === "running",
    );
  return (
    <WorkflowTheme
      snapshot={snapshot}
      overlayRoot={overlayRoot}
      className="yomni-wf-workbench"
    >
      <style>{css}</style>
      <ManagementWorkspace
        className={
          editor || selectedRun
            ? "yomni-wf-canvas-workspace"
            : "yomni-workbench-collection"
        }
        variant={editor || selectedRun ? "canvas" : "collection"}
        title={
          selectedRun
            ? run?.graph.title || t("Workflow run", "工作流运行")
            : editor?.graph.title || t("Workflows", "工作流")
        }
        navigation={
          editor || selectedRun ? (
            <Tooltip
              content={
                selectedRun && editor
                  ? t("Back to workflow", "返回工作流")
                  : t("Back to workflows", "返回工作流列表")
              }
            >
              <IconButton
                className="yomni-wf-back"
                variant="quiet"
                aria-label={
                  selectedRun && editor
                    ? t("Back to workflow", "返回工作流")
                    : t("Back to workflows", "返回工作流列表")
                }
                disabled={busy}
                onClick={selectedRun ? () => setSelectedRun(undefined) : back}
              >
                <ArrowLeft size={15} />
              </IconButton>
            </Tooltip>
          ) : undefined
        }
        actions={
          !editor && !selectedRun ? (
            <>
              <Tooltip content={t("Refresh workflows", "刷新工作流")}>
                <IconButton
                  variant="quiet"
                  aria-label={t("Refresh workflows", "刷新工作流")}
                  disabled={busy}
                  aria-busy={busyAction === "refresh" || undefined}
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
          ) : selectedRun ? (
            <>
              {run && <RunProgress record={run} locale={locale} />}
              <span
                className={`yomni-wf-run-status yomni-wf-run-${run?.status}`}
              >
                {run
                  ? workflowStatus(run.status, locale)
                  : t("Run unavailable", "运行记录不可用")}
              </span>
              {run?.status === "running" && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act("stop", { flowId: run.id })}
                >
                  {t("Stop run", "停止运行")}
                </Button>
              )}
              {run?.status === "failed" && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act("resume", { flowId: run.id })}
                >
                  {t("Resume failed node", "续跑失败节点")}
                </Button>
              )}
            </>
          ) : editor ? (
            <>
              <span className="yomni-wf-save-status" role="status">
                {dirty
                  ? t("Unsaved changes", "有未保存的修改")
                  : t("Saved", "已保存")}
              </span>
              <Tooltip content={t("Rename workflow", "重命名工作流")}>
                <IconButton
                  variant="quiet"
                  aria-label={t("Rename workflow", "重命名工作流")}
                  disabled={busy}
                  onClick={() => {
                    setName(editor.graph.title);
                    setNameDialog("rename");
                  }}
                >
                  <Pencil size={15} />
                </IconButton>
              </Tooltip>
              {editor.workflowId && (
                <Tooltip content={t("Run history", "运行记录")}>
                  <IconButton
                    variant="quiet"
                    aria-label={t("Run history", "运行记录")}
                    onClick={() => setHistoryOpen(true)}
                  >
                    <Clock3 size={15} />
                  </IconButton>
                </Tooltip>
              )}
              <Button
                variant="outline"
                disabled={busy || !dirty || !validSelection(editor.selection)}
                onClick={() => void save()}
              >
                {busy
                  ? t("Saving…", "保存中…")
                  : t("Save workflow", "保存工作流")}
              </Button>
              {current && (
                <Button
                  variant="primary"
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
        {!editor && !selectedRun && (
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
                  label={searchLabel}
                  hideLabel
                  leftIcon={<Search size={15} />}
                  placeholder={searchLabel}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Escape" &&
                      query &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.stopPropagation();
                      setQuery("");
                    }
                  }}
                  value={query}
                  onChange={setQuery}
                />
              }
            />
          </>
        )}
        {selectedRun ? (
          run ? (
            <section className="yomni-wf-run-detail yomni-workbench-reveal">
              <WorkflowCanvas
                key={run.id}
                graph={run.graph}
                models={models}
                executors={data?.executors}
                selection={run.selection}
                locale={locale}
                states={run.nodes}
                editable={false}
                fill
                viewportHeight="100%"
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
            <WorkflowCanvas
              key={editor.workflowId || "new"}
              graph={editor.graph}
              models={models}
              executors={data?.executors}
              selection={editor.selection}
              onSelectionChange={changeModel}
              locale={locale}
              editable={!busy}
              fill
              viewportHeight="100%"
              onChange={(graph) => change({ graph })}
            />
          </>
        ) : tab === "runs" ? (
          <RunList
            records={runRecords}
            locale={locale}
            onOpen={setSelectedRun}
            clearSearch={query ? () => setQuery("") : undefined}
          />
        ) : records.length ? (
          <div className="yomni-wf-definition-grid yomni-workbench-rows yomni-workbench-reveal">
            {records.map((item) => {
              const latest = item.lastFlowId
                ? flowsById.get(item.lastFlowId)
                : undefined;
              const trigger = triggerByWorkflow.get(item.id);
              const triggerLabel = !trigger
                ? t("Manual", "手动触发")
                : trigger.status === "paused"
                  ? t("Event paused", "事件已暂停")
                  : trigger.status === "unavailable"
                    ? t("Connector unavailable", "连接器不可用")
                    : t("MCP event", "MCP 事件");
              const count = item.graph.nodes.length;
              return (
                <CatalogCard
                  key={item.id}
                  layout="row"
                  title={item.title}
                  icon={<WorkflowThumbnail graph={item.graph} />}
                  onOpen={() => open(item)}
                  byline={`${triggerLabel} · ${t(`${count} ${count === 1 ? "node" : "nodes"}`, `${count} 个节点`)}`}
                  metadata={
                    <>
                      {(latest || item.lastRunAt) && (
                        <RunTime
                          timestamp={latest?.createdAt ?? item.lastRunAt!}
                          locale={locale}
                        />
                      )}
                      <span
                        className={`yomni-wf-run-status yomni-wf-run-${latest?.status ?? "idle"}`}
                      >
                        {latest
                          ? workflowStatus(latest.status, locale)
                          : item.lastRunAt
                            ? t("No record", "暂无记录")
                            : t("Not run yet", "尚未运行")}
                      </span>
                    </>
                  }
                  action={
                    <div className="yomni-wf-actions">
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
                          ...(item.projectId &&
                          item.projectId === data?.currentProjectId
                            ? [
                                {
                                  label: t("MCP event trigger", "MCP 事件触发"),
                                  disabled: busy,
                                  onSelect: () => setEventWorkflow(item.id),
                                },
                              ]
                            : []),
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
      {eventWorkflow && (
        <WorkflowEventDialog
          key={eventWorkflow}
          workflowId={eventWorkflow}
          data={data}
          locale={locale}
          busy={busy}
          close={() => setEventWorkflow(undefined)}
          act={act}
          openRun={(flowId) => {
            setEventWorkflow(undefined);
            setSelectedRun(flowId);
          }}
        />
      )}
      <Dialog
        open={!!nameDialog}
        onOpenChange={(open) => {
          if (!open) setNameDialog(undefined);
        }}
        size="compact"
        title={
          nameDialog === "rename"
            ? t("Rename workflow", "重命名工作流")
            : t("New workflow", "新建工作流")
        }
        footer={
          <>
            <Button variant="quiet" onClick={() => setNameDialog(undefined)}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              variant="primary"
              type="submit"
              form="yomni-workflow-name"
              disabled={!name.trim()}
            >
              {nameDialog === "rename"
                ? t("Confirm", "确认")
                : t("Create", "创建")}
            </Button>
          </>
        }
      >
        <form
          id="yomni-workflow-name"
          onSubmit={(event) => {
            event.preventDefault();
            const title = name.trim();
            if (!title) return;
            if (nameDialog === "rename" && editor) {
              change({ graph: { ...editor.graph, title } });
              setNameDialog(undefined);
            } else createNamed(title);
          }}
        >
          <Input
            ref={nameInput}
            label={t("Workflow name", "工作流名称")}
            maxLength={120}
            value={name}
            onChange={setName}
          />
          {error && <DialogNotice tone="error">{error}</DialogNotice>}
        </form>
      </Dialog>
      <Dialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title={t("Run history", "运行记录")}
      >
        <RunList
          records={runRecords}
          locale={locale}
          onOpen={(id) => {
            setHistoryOpen(false);
            setSelectedRun(id);
          }}
        />
      </Dialog>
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

function RunTime({ timestamp, locale }: { timestamp: string; locale: string }) {
  return (
    <time dateTime={timestamp} className="yomni-wf-run-time">
      {new Date(timestamp).toLocaleString(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      })}
    </time>
  );
}

function RunProgress({
  record,
  locale,
}: {
  record: FlowRecord;
  locale: string;
}) {
  const t = workflowText(locale);
  const steps = record.graph.nodes.filter(
    ({ id }) => record.nodes[id]?.status !== "skipped",
  );
  const done = steps.filter(
    ({ id }) => record.nodes[id]?.status === "completed",
  ).length;
  const total = steps.length;
  return (
    <span className="yomni-wf-progress">
      {t(`${done}/${total} nodes`, `完成 ${done}/${total} 个节点`)}
    </span>
  );
}

function RunList({
  records,
  locale,
  onOpen,
  clearSearch,
}: {
  records: FlowRecord[];
  locale: string;
  onOpen(id: string): void;
  clearSearch?: (() => void) | undefined;
}) {
  const t = workflowText(locale);
  if (!records.length)
    return (
      <CollectionState
        variant="outlined"
        title={
          clearSearch
            ? t("No runs found", "没有找到运行记录")
            : t("No runs yet", "尚无运行记录")
        }
        action={
          clearSearch && (
            <Button variant="outline" onClick={clearSearch}>
              {t("Clear search", "清除搜索")}
            </Button>
          )
        }
        icon={<Clock3 size={24} />}
      />
    );
  return (
    <div className="yomni-wf-run-list yomni-workbench-reveal">
      {records.map((item) => (
        <Button
          variant="quiet"
          key={item.id}
          className="yomni-wf-run-row"
          onClick={() => onOpen(item.id)}
        >
          <WorkflowThumbnail graph={item.graph} states={item.nodes} />
          <span className="yomni-wf-run-copy">
            <strong>
              {item.graph.title || t("Workflow run", "工作流运行")}
            </strong>
            <RunTime timestamp={item.createdAt} locale={locale} />
          </span>
          <RunProgress record={item} locale={locale} />
          <span className={`yomni-wf-run-status yomni-wf-run-${item.status}`}>
            {workflowStatus(item.status, locale)}
          </span>
        </Button>
      ))}
    </div>
  );
}
