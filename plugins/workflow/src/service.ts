import { randomUUID } from "node:crypto";
import type {
  ModelSelection,
  PluginContext,
  ToolContext,
} from "@anypal/contracts";
import {
  nextScheduleTime,
  normalizeGraph,
  type WorkflowContextMode,
  type WorkflowGraph,
  type WorkflowSchedule,
} from "./graph";
import { WorkflowRunner, type WorkflowOutcome } from "./runner";
import {
  WorkflowStore,
  type FlowRecord,
  type ScheduledWorkflow,
} from "./store";

type Pending = { context: ToolContext; finish(result: unknown): void };
type Action = { action: string; value?: string };
const asObject = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("输入内容无效。");
  return value as Record<string, unknown>;
};
const jsonValue = (raw?: string): Record<string, unknown> =>
  asObject(JSON.parse(raw ?? "{}"));
const contextMode = (value: unknown): WorkflowContextMode =>
  value === "none" || value === "shared" ? value : "handoff";

/** A child may inspect only the workflow that recorded its session as a node. */
export function canViewWorkflowCanvas(
  flow: FlowRecord | undefined,
  context: Pick<ToolContext, "projectId" | "sessionId">,
): flow is FlowRecord {
  return !!flow &&
    flow.projectId === context.projectId &&
    (flow.parentSessionId === context.sessionId ||
      Object.values(flow.nodes).some(
        (node) => node.sessionId === context.sessionId,
      ));
}

export class WorkflowService {
  readonly store: WorkflowStore;
  readonly runner: WorkflowRunner;
  private pending = new Map<string, Pending>();
  private timer?: ReturnType<typeof setTimeout>;
  private ticking = false;
  constructor(private readonly host: PluginContext) {
    this.store = new WorkflowStore(host.storagePath);
    this.runner = new WorkflowRunner(host, this.store);
  }
  async initialize(): Promise<void> {
    await this.store.load();
    for (const flow of this.store.allFlows()) {
      if (flow.status !== "running") continue;
      flow.status = "failed";
      flow.error = "应用退出时工作流中断；检查节点结果后继续运行。";
      for (const node of Object.values(flow.nodes)) {
        if (node.status === "running" || node.status === "scheduled") {
          node.status = "failed";
          node.error = flow.error;
          node.finishedAt = new Date().toISOString();
        }
      }
      await this.store.saveFlow(flow);
    }
    const now = Date.now();
    for (const task of this.store.tasks()) {
      if (
        !task.nextAt ||
        task.paused ||
        Date.parse(task.nextAt) > now ||
        task.schedule.wakeWhenClosed
      )
        continue;
      const next = nextScheduleTime(task.schedule, now);
      task.nextAt = next === null ? null : new Date(next).toISOString();
      task.updatedAt = new Date().toISOString();
      await this.store.saveTask(task);
    }
    this.scheduleTick();
  }
  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const pending of this.pending.values())
      pending.finish({ success: false, error: "Workflow was interrupted" });
    this.pending.clear();
  }
  private newFlow(
    projectId: string,
    parentSessionId: string,
    graph: WorkflowGraph,
    selection: ModelSelection,
    options?: {
      toolCallId?: string;
      taskId?: string;
      contextMode?: WorkflowContextMode;
      workspacePath?: string;
    },
  ): FlowRecord {
    const now = new Date().toISOString();
    return {
      id: randomUUID(),
      projectId,
      ...(options?.workspacePath ? { workspacePath: options.workspacePath } : {}),
      parentSessionId,
      ...(options?.toolCallId ? { toolCallId: options.toolCallId } : {}),
      ...(options?.taskId ? { taskId: options.taskId } : {}),
      graph,
      contextMode: options?.contextMode ?? "handoff",
      selection,
      status: "draft",
      nodes: Object.fromEntries(
        graph.nodes.map((node) => [node.id, { status: "pending" }]),
      ),
      createdAt: now,
      updatedAt: now,
    };
  }
  async generate(input: unknown, context: ToolContext): Promise<unknown> {
    if (
      !context.projectId ||
      !context.sessionId ||
      !context.toolCallId ||
      !this.host.scheduling
    )
      throw new Error("工作流需要当前项目和会话。");
    const graph = normalizeGraph(input);
    const target = await this.host.scheduling.capture(context);
    const flow = this.newFlow(
      context.projectId,
      context.sessionId,
      graph,
      target.selection,
      { toolCallId: context.toolCallId, workspacePath: context.workspacePath },
    );
    await this.store.saveFlow(flow);
    this.host.invalidateUi?.(context.sessionId);
    return new Promise((resolve) => {
      const id = flow.id;
      const finish = (result: unknown) => {
        if (this.pending.get(id)?.finish !== finish) return;
        this.pending.delete(id);
        context.signal.removeEventListener("abort", abort);
        resolve(result);
      };
      const abort = () =>
        finish({ success: false, error: "Workflow was interrupted" });
      this.pending.set(id, { context, finish });
      context.signal.addEventListener("abort", abort, { once: true });
      if (context.signal.aborted) abort();
    });
  }
  async resume(input: unknown, context: ToolContext): Promise<WorkflowOutcome> {
    const value = asObject(input);
    const flow = this.ownedFlow(String(value.flowId ?? ""), context);
    const failed = flow.graph.nodes.find(
      (node) => flow.nodes[node.id]?.status === "failed",
    );
    if (!failed) throw new Error("没有可续跑的失败节点。");
    return this.runner.run(
      flow.id,
      context.signal,
      failed.id,
      typeof value.continuePrompt === "string" ? value.continuePrompt : "",
    );
  }
  snapshot(context: ToolContext, toolCallId?: string) {
    const projectId = context.projectId ?? "";
    const flow = toolCallId
      ? this.store
          .flows(projectId, context.sessionId)
          .find((item) => item.toolCallId === toolCallId)
      : undefined;
    return {
      flow,
      flows: this.store.flows(projectId, context.sessionId),
      tasks: this.store.tasks(projectId),
      mode: this.store.mode(projectId, context.sessionId),
      pending: flow ? this.pending.has(flow.id) : false,
      active: flow ? this.runner.isActive(flow.id) : false,
    };
  }
  private ownedFlow(id: string, context: ToolContext): FlowRecord {
    const flow = this.store.flow(id);
    if (
      !flow ||
      flow.projectId !== context.projectId ||
      (context.sessionId
        ? flow.parentSessionId !== context.sessionId
        : !flow.taskId)
    )
      throw new Error("此工作流不属于当前会话。");
    return flow;
  }
  async act(
    input: Action,
    context: ToolContext,
    toolCallId?: string,
  ): Promise<unknown> {
    const value = jsonValue(input.value);
    const action = input.action;
    if (!context.projectId) throw new Error("需要选择项目。");
    if (action === "toggleMode") {
      await this.store.setMode(
        context.projectId,
        context.sessionId,
        value.enabled === true,
      );
      this.host.invalidateUi?.(context.sessionId || undefined);
      return { enabled: value.enabled === true };
    }
    if (action === "createTask") return this.createTask(value, context);
    if (
      action === "pauseTask" ||
      action === "removeTask" ||
      action === "runTask" ||
      action === "updateTask"
    )
      return this.taskAction(action, value, context);
    const flowId = String(value.flowId ?? "");
    const flow = this.ownedFlow(flowId, context);
    if (toolCallId && flow.toolCallId !== toolCallId)
      throw new Error("工具调用与工作流不匹配。");
    if (action === "openCanvas") {
      if (!this.host.panels) throw new Error("右侧面板暂不可用。");
      await this.host.panels.open("pal.workflow.canvas", flow.id, context);
      return { ok: true };
    }
    if (action === "updateGraph") {
      if (flow.status !== "draft") throw new Error("执行中的工作流不能编辑。");
      flow.graph = normalizeGraph(value.graph);
      flow.nodes = Object.fromEntries(
        flow.graph.nodes.map((node) => [node.id, { status: "pending" }]),
      );
      flow.updatedAt = new Date().toISOString();
      await this.store.saveFlow(flow);
      this.host.invalidateUi?.(context.sessionId);
      return { ok: true };
    }
    if (action === "feedback") {
      const pending = this.pending.get(flow.id);
      if (!pending) throw new Error("工作流已结束，无法提交修改意见。");
      const text = String(value.text ?? "").trim();
      if (!text) throw new Error("请填写希望修改的内容。");
      pending.finish({ userResponse: text });
      return { ok: true };
    }
    if (action === "execute") {
      const pending = this.pending.get(flow.id);
      if (!pending) throw new Error("工作流已结束，无法从此卡片执行。");
      if (this.runner.isActive(flow.id)) return { ok: true };
      void this.runner.run(flow.id, pending.context.signal).then(
        (result) => pending.finish(result),
        (error) => pending.finish({ success: false, error: String(error) }),
      );
      return { ok: true };
    }
    if (action === "stop") {
      await this.runner.stop(flow.id);
      return { ok: true };
    }
    if (action === "resume") {
      if (this.runner.isActive(flow.id)) return { ok: true };
      if (!this.host.runBackground) throw new Error("后台任务服务暂不可用。");
      const failed = flow.graph.nodes.find(
        (node) => flow.nodes[node.id]?.status === "failed",
      );
      this.host.runBackground(
        { ...context, label: `续跑 ${flow.graph.title || "工作流"}` },
        async (signal) => {
          await this.runner.run(
            flow.id,
            signal,
            failed?.id,
            typeof value.continuePrompt === "string"
              ? value.continuePrompt
              : "",
          );
        },
      );
      return { ok: true };
    }
    if (action === "scheduleFlow")
      return this.createTask(
        {
          ...value,
          graph: flow.graph,
          selection: flow.selection,
          parentSessionId: flow.parentSessionId,
        },
        context,
      );
    throw new Error("未知的工作流操作。");
  }
  private async createTask(
    value: Record<string, unknown>,
    context: ToolContext,
  ) {
    if (!this.host.scheduling?.target)
      throw new Error("定时任务运行服务暂不可用。");
    const graph = normalizeGraph(value.graph);
    const schedule = asObject(value.schedule) as unknown as WorkflowSchedule;
    const now = Date.now();
    const next = nextScheduleTime(schedule, now);
    if (schedule.type === "once" && next === null)
      throw new Error("执行时间必须晚于当前时间。");
    const selected = asObject(value.selection) as unknown as ModelSelection;
    const target = await this.host.scheduling.target(
      context.projectId!,
      "",
      selected,
    );
    const timestamp = new Date().toISOString();
    const task: ScheduledWorkflow = {
      id: randomUUID(),
      projectId: context.projectId!,
      ...(context.workspacePath ? { workspacePath: context.workspacePath } : {}),
      parentSessionId:
        typeof value.parentSessionId === "string"
          ? value.parentSessionId
          : context.sessionId,
      title:
        typeof value.title === "string" && value.title.trim()
          ? value.title.trim().slice(0, 120)
          : graph.title || "工作流",
      graph,
      contextMode: contextMode(value.contextMode),
      selection: target.selection,
      schedule,
      nextAt: next === null ? null : new Date(next).toISOString(),
      paused: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.store.saveTask(task);
    this.scheduleTick();
    this.host.invalidateUi?.(context.sessionId);
    return { id: task.id };
  }
  private async taskAction(
    action: string,
    value: Record<string, unknown>,
    context: ToolContext,
  ) {
    const task = this.store.task(String(value.taskId ?? ""));
    if (!task || task.projectId !== context.projectId)
      throw new Error("找不到此定时工作流。");
    if (action === "removeTask") {
      await this.store.removeTask(task.id);
    } else if (action === "updateTask") {
      if (context.workspacePath) task.workspacePath = context.workspacePath;
      task.graph = normalizeGraph(value.graph);
      task.title =
        typeof value.title === "string" && value.title.trim()
          ? value.title.trim().slice(0, 120)
          : task.graph.title || "工作流";
      task.contextMode = contextMode(value.contextMode);
      task.schedule = asObject(value.schedule) as unknown as WorkflowSchedule;
      const next = nextScheduleTime(task.schedule, Date.now());
      if (next === null) throw new Error("执行时间必须晚于当前时间。");
      if (!this.host.scheduling?.target)
        throw new Error("定时任务运行服务暂不可用。");
      task.selection = (
        await this.host.scheduling.target(
          task.projectId,
          "",
          asObject(value.selection) as unknown as ModelSelection,
        )
      ).selection;
      task.nextAt = new Date(next).toISOString();
      task.updatedAt = new Date().toISOString();
      await this.store.saveTask(task);
    } else if (action === "pauseTask") {
      task.paused = value.paused === true;
      task.updatedAt = new Date().toISOString();
      await this.store.saveTask(task);
    } else {
      if (!this.host.runBackground) throw new Error("后台任务服务暂不可用。");
      this.host.runBackground(
        { ...context, label: `运行 ${task.title}` },
        async (signal) => {
          await this.fireTask(task, signal);
        },
      );
    }
    this.scheduleTick();
    this.host.invalidateUi?.(context.sessionId);
    return { ok: true };
  }
  private scheduleTick(): void {
    if (this.timer) clearTimeout(this.timer);
    const due = this.store
      .tasks()
      .filter((task) => !task.paused && task.nextAt)
      .map((task) => Date.parse(task.nextAt!))
      .filter(Number.isFinite);
    if (!due.length || this.host.signal.aborted) return;
    this.timer = setTimeout(
      () => void this.tick(),
      Math.max(0, Math.min(Math.min(...due) - Date.now(), 60_000)),
    );
  }
  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = Date.now();
      for (const task of this.store.tasks()) {
        if (task.paused || !task.nextAt || Date.parse(task.nextAt) > now)
          continue;
        const next = nextScheduleTime(task.schedule, now);
        task.nextAt = next === null ? null : new Date(next).toISOString();
        task.updatedAt = new Date().toISOString();
        await this.store.saveTask(task);
        void this.fireTask(task).catch((error) =>
          console.warn("Scheduled workflow failed", error),
        );
      }
    } finally {
      this.ticking = false;
      this.scheduleTick();
    }
  }
  private async fireTask(
    task: ScheduledWorkflow,
    signal = this.host.signal,
  ): Promise<void> {
    if (!this.host.scheduling) throw new Error("定时任务运行服务暂不可用。");
    const flow = this.newFlow(
      task.projectId,
      task.parentSessionId,
      task.graph,
      task.selection,
      { taskId: task.id, contextMode: task.contextMode, workspacePath: task.workspacePath },
    );
    await this.store.saveFlow(flow);
    task.lastFlowId = flow.id;
    task.lastRunAt = new Date().toISOString();
    task.runCount = (task.runCount ?? 0) + 1;
    delete task.lastError;
    task.updatedAt = new Date().toISOString();
    await this.store.saveTask(task);
    this.host.invalidateUi?.(task.parentSessionId);
    try {
      const outcome = await this.runner.run(flow.id, signal);
      if (!outcome.success)
        task.lastError = outcome.failedNode?.error ?? "工作流未完成";
    } catch (error) {
      const current = this.store.flow(flow.id) ?? flow;
      current.status = "failed";
      current.error = error instanceof Error ? error.message : String(error);
      await this.store.saveFlow(current);
      task.lastError = current.error;
    } finally {
      task.updatedAt = new Date().toISOString();
      await this.store.saveTask(task);
      this.host.invalidateUi?.(task.parentSessionId);
    }
  }
}
