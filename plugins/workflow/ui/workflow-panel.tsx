import React, { useState } from "react";
import { Button, Input } from "@anypal/ui";
import type {
  WorkflowGraph,
  WorkflowContextMode,
  WorkflowSchedule,
} from "../src/graph";
import { normalizeGraph } from "../src/graph";
import type { FlowRecord, ScheduledWorkflow } from "../src/store";
import { WorkflowCanvas } from "./canvas";
import css from "./workflow.css";

type Snapshot = {
  tasks: ScheduledWorkflow[];
  flows: FlowRecord[];
  models: {
    profileId: string;
    name: string;
    models: string[];
    efforts?: Record<string, string[]>;
  }[];
};
const newGraph = (): WorkflowGraph => ({
  title: "",
  nodes: [
    {
      id: "task-1",
      label: "任务 1",
      prompt: "",
      description: "",
      position: { x: 40, y: 60 },
    },
  ],
  edges: [],
});
const localDatetime = (iso: string) => {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
};

export default function WorkflowPanel({
  data,
  busy,
  error,
  act,
  openConversation,
}: {
  data?: unknown;
  busy?: boolean;
  error?: string;
  act?(action: string, value?: string): Promise<boolean>;
  openConversation?(sessionId: string): void;
}) {
  const snapshot = data as Snapshot | undefined;
  const [graph, setGraph] = useState<WorkflowGraph>(newGraph);
  const [editing, setEditing] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string>();
  const [selectedFlowId, setSelectedFlowId] = useState<string>();
  const [scheduleType, setScheduleType] = useState<
    "once" | "interval" | "daily"
  >("once");
  const [executeAt, setExecuteAt] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState("60");
  const [dailyTime, setDailyTime] = useState("09:00");
  const [wakeWhenClosed, setWakeWhenClosed] = useState(false);
  const [contextMode, setContextMode] =
    useState<WorkflowContextMode>("handoff");
  const [profileId, setProfileId] = useState("");
  const [model, setModel] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState("medium");
  const [message, setMessage] = useState("");
  const send = async (action: string, value: Record<string, unknown>) => {
    const ok = await act?.(action, JSON.stringify(value));
    if (ok) setMessage("");
    return ok;
  };
  const create = async () => {
    try {
      normalizeGraph(graph);
      const [hour, minute] = dailyTime.split(":").map(Number);
      if (scheduleType === "once" && !Number.isFinite(Date.parse(executeAt)))
        throw new Error("请选择有效的执行时间。");
      const schedule: WorkflowSchedule =
        scheduleType === "once"
          ? {
              type: "once",
              executeAt: new Date(executeAt).toISOString(),
              wakeWhenClosed,
            }
          : scheduleType === "interval"
            ? {
                type: "recurring",
                mode: "interval",
                intervalMs: Number(intervalMinutes) * 60_000,
                wakeWhenClosed,
              }
            : {
                type: "recurring",
                mode: "daily",
                hour: hour!,
                minute: minute!,
                wakeWhenClosed,
              };
      const ok = await send(editingTaskId ? "updateTask" : "createTask", {
        ...(editingTaskId ? { taskId: editingTaskId } : {}),
        title: graph.title,
        graph,
        schedule,
        contextMode,
        selection: { profileId, model, reasoningEffort },
      });
      if (ok) {
        setEditing(false);
        setEditingTaskId(undefined);
      }
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "请检查定时设置。");
    }
  };
  const edit = (task: ScheduledWorkflow) => {
    setGraph(task.graph);
    setEditingTaskId(task.id);
    setEditing(true);
    setContextMode(task.contextMode);
    setProfileId(task.selection.profileId);
    setModel(task.selection.model);
    setReasoningEffort(task.selection.reasoningEffort);
    setWakeWhenClosed(task.schedule.wakeWhenClosed === true);
    if (task.schedule.type === "once") {
      setScheduleType("once");
      setExecuteAt(localDatetime(task.schedule.executeAt));
    } else if (task.schedule.mode === "interval") {
      setScheduleType("interval");
      setIntervalMinutes(String(task.schedule.intervalMs / 60_000));
    } else {
      setScheduleType("daily");
      setDailyTime(
        `${String(task.schedule.hour).padStart(2, "0")}:${String(task.schedule.minute).padStart(2, "0")}`,
      );
    }
  };
  const selectedFlow = snapshot?.flows.find(
    (flow) => flow.id === selectedFlowId && flow.taskId,
  );
  return (
    <div className="pal-wf-panel">
      <style>{css}</style>
      <header className="pal-wf-panel-header">
        <div>
          <h2>工作流</h2>
          <p>按依赖关系执行 Agent 与脚本任务，或设定定时触发。</p>
        </div>
        <Button
          size="small"
          onClick={() => {
            setGraph(newGraph());
            setEditingTaskId(undefined);
            setEditing(true);
          }}
        >
          新建定时工作流
        </Button>
      </header>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {editing && (
        <section className="pal-wf-setup">
          <div className="pal-wf-settings">
            <Input
              label="名称"
              value={graph.title}
              onChange={(title) => setGraph({ ...graph, title })}
            />
            <label>
              模型配置
              <select
                value={profileId}
                onChange={(event) => {
                  setProfileId(event.target.value);
                  const selected = snapshot?.models.find(
                    (item) => item.profileId === event.target.value,
                  );
                  const firstModel = selected?.models[0] ?? "";
                  setModel(firstModel);
                  setReasoningEffort(
                    selected?.efforts?.[firstModel]?.[0] ?? "medium",
                  );
                }}
              >
                <option value="">选择配置</option>
                {snapshot?.models.map((item) => (
                  <option key={item.profileId} value={item.profileId}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              模型
              <select
                value={model}
                onChange={(event) => {
                  setModel(event.target.value);
                  setReasoningEffort(
                    snapshot?.models.find(
                      (item) => item.profileId === profileId,
                    )?.efforts?.[event.target.value]?.[0] ?? "medium",
                  );
                }}
              >
                <option value="">选择模型</option>
                {snapshot?.models
                  .find((item) => item.profileId === profileId)
                  ?.models.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              思考等级
              <select
                value={reasoningEffort}
                onChange={(event) => setReasoningEffort(event.target.value)}
              >
                {(
                  snapshot?.models.find((item) => item.profileId === profileId)
                    ?.efforts?.[model] ?? [
                    "none",
                    "minimal",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                  ]
                ).map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label>
              上下文
              <select
                value={contextMode}
                onChange={(event) =>
                  setContextMode(event.target.value as WorkflowContextMode)
                }
              >
                <option value="handoff">前置节点交接</option>
                <option value="none">互相隔离</option>
                <option value="shared">共享会话</option>
              </select>
            </label>
            <label>
              触发方式
              <select
                value={scheduleType}
                onChange={(event) =>
                  setScheduleType(event.target.value as typeof scheduleType)
                }
              >
                <option value="once">一次性</option>
                <option value="interval">固定间隔</option>
                <option value="daily">每天</option>
              </select>
            </label>
            {scheduleType === "once" && (
              <Input
                label="执行时间"
                type="datetime-local"
                value={executeAt}
                onChange={setExecuteAt}
              />
            )}
            {scheduleType === "interval" && (
              <Input
                label="间隔（分钟）"
                type="number"
                min="1"
                value={intervalMinutes}
                onChange={setIntervalMinutes}
              />
            )}
            {scheduleType === "daily" && (
              <Input
                label="每天时间"
                type="time"
                value={dailyTime}
                onChange={setDailyTime}
              />
            )}
            <label className="pal-wf-check">
              <input
                type="checkbox"
                checked={wakeWhenClosed}
                onChange={(event) => setWakeWhenClosed(event.target.checked)}
              />
              应用关闭期间到期后，下次启动时补跑
            </label>
          </div>
          <WorkflowCanvas graph={graph} models={snapshot?.models} selection={{ profileId, model }} contextMode={contextMode} editable onChange={setGraph} />
          <div className="pal-wf-actions">
            <Button
              size="small"
              variant="quiet"
              onClick={() => setEditing(false)}
            >
              取消
            </Button>
            <Button
              size="small"
              disabled={busy || !profileId || !model}
              onClick={() => void create()}
            >
              {editingTaskId ? "保存修改" : "保存定时工作流"}
            </Button>
          </div>
        </section>
      )}
      <section className="pal-wf-list">
        <h3>定时任务</h3>
        {!snapshot?.tasks.length && <p>暂无定时工作流。</p>}
        {snapshot?.tasks.map((task) => (
          <article key={task.id} className="pal-wf-list-item">
            <div>
              <strong>{task.title}</strong>
              <small>
                {task.paused
                  ? "已暂停"
                  : task.nextAt
                    ? `下次 ${new Date(task.nextAt).toLocaleString()}`
                    : "已完成"}
              </small>
              {task.lastError && (
                <small>上次运行未完成，请查看最近运行。</small>
              )}
            </div>
            <div className="pal-wf-actions">
              <Button
                size="small"
                variant="quiet"
                disabled={busy}
                onClick={() => edit(task)}
              >
                编辑
              </Button>
              <Button
                size="small"
                variant="quiet"
                disabled={busy}
                onClick={() => void send("runTask", { taskId: task.id })}
              >
                立即运行
              </Button>
              <Button
                size="small"
                variant="quiet"
                disabled={busy}
                onClick={() =>
                  void send("pauseTask", {
                    taskId: task.id,
                    paused: !task.paused,
                  })
                }
              >
                {task.paused ? "恢复" : "暂停"}
              </Button>
              <Button
                size="small"
                variant="quiet"
                disabled={busy}
                onClick={() => void send("removeTask", { taskId: task.id })}
              >
                删除
              </Button>
            </div>
          </article>
        ))}
      </section>
      <section className="pal-wf-list">
        <h3>最近运行</h3>
        {snapshot?.flows
          .filter((flow) => flow.taskId)
          .slice(-10)
          .reverse()
          .map((flow) => (
            <article key={flow.id} className="pal-wf-list-item">
              <div>
                <strong>{flow.graph.title || "工作流"}</strong>
                <small>
                  {flow.status} · {new Date(flow.createdAt).toLocaleString()}
                </small>
              </div>
              <Button
                size="small"
                variant="quiet"
                onClick={() => setSelectedFlowId(flow.id)}
              >
                查看画布
              </Button>
            </article>
          ))}
        {selectedFlow && (
          <>
            <WorkflowCanvas
              graph={selectedFlow.graph}
              models={snapshot?.models}
              selection={selectedFlow.selection}
              contextMode={selectedFlow.contextMode}
              states={selectedFlow.nodes}
              editable={false}
              onOpenConversation={openConversation}
            />
            <div className="pal-wf-actions">
              {selectedFlow.status === "running" && (
                <Button
                  size="small"
                  variant="quiet"
                  onClick={() => void send("stop", { flowId: selectedFlow.id })}
                >
                  停止
                </Button>
              )}
              {selectedFlow.status === "failed" && (
                <Button
                  size="small"
                  onClick={() =>
                    void send("resume", { flowId: selectedFlow.id })
                  }
                >
                  续跑失败节点
                </Button>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
