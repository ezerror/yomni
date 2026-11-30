import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import { randomUUID } from "node:crypto";
import type {
  AutomationOverviewEntry,
  ModelSelection,
  PluginContext,
  ToolContext,
  ConversationExecutorCatalog,
} from "@yomni/contracts";
import { normalizeGraph, type WorkflowGraph } from "./graph";
import { WorkflowRunner, type WorkflowOutcome } from "./runner";
import { workflowScheduling, type WorkflowScheduling } from "./scheduling";
import {
  normalizeWorkflowNodeSelections,
  resolveWorkflowNodeSelection,
  type WorkflowModelOption,
} from "./model-selection";
import {
  WorkflowStore,
  type FlowRecord,
  type WorkflowDefinition,
} from "./store";
import { WorkflowEventTriggers } from "./event-triggers";
import type { WorkflowEvent, WorkflowEventReceipt } from "./event-inbox";
import type { ConnectorEventType } from "@yomni/contracts";

type DomainPluginContext = PluginContext &
  AgentPluginCapabilities &
  DesktopPluginCapabilities;

type Pending = { context: ToolContext; finish(result: unknown): void };
type Action = { action: string; value?: string };
export const WORKFLOW_WORKBENCH_ID = "yomni.workflow.workbench";
const asObject = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("输入内容无效。");
  return value as Record<string, unknown>;
};
const jsonValue = (raw?: string): Record<string, unknown> =>
  asObject(JSON.parse(raw ?? "{}"));

/** A child may inspect only the workflow that recorded its session as a node. */
export function canViewWorkflowCanvas(
  flow: FlowRecord | undefined,
  context: Pick<ToolContext, "projectId" | "sessionId">,
): flow is FlowRecord {
  return (
    !!flow &&
    flow.projectId === context.projectId &&
    (flow.parentSessionId === context.sessionId ||
      Object.values(flow.nodes).some(
        (node) => node.sessionId === context.sessionId,
      ))
  );
}

export class WorkflowService {
  readonly store: WorkflowStore;
  readonly runner: WorkflowRunner;
  readonly events: WorkflowEventTriggers;
  private readonly eventCatalog = new Map<
    string,
    { connectorId: string; types: readonly ConnectorEventType[] }
  >();
  private readonly savedFlows = new Map<string, string>();
  private pending = new Map<string, Pending>();
  private workflowWrites: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: DomainPluginContext,
    private readonly scheduling: WorkflowScheduling = workflowScheduling(host),
  ) {
    this.store = new WorkflowStore(host.storagePath);
    this.runner = new WorkflowRunner(host, this.store, scheduling);
    this.events = new WorkflowEventTriggers(host.storagePath, {
      signal: host.signal,
      connector: () => host.services?.connectorEvents,
      workflowExists: (projectId, workflowId) =>
        this.store.workflow(workflowId)?.projectId === projectId,
      run: (receipt, source, execution) =>
        this.runEvent(receipt, source, execution),
      changed: () => host.invalidateUi?.(),
    });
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
    await this.events.initialize();
  }
  dispose(): void {
    for (const pending of this.pending.values())
      pending.finish({ success: false, error: "Workflow was interrupted" });
    this.pending.clear();
  }
  async eventSnapshot(context: ToolContext) {
    if (!context.projectId) return {};
    const projectId = context.projectId;
    const triggers = this.events.inbox.list(projectId);
    return {
      eventSources: await this.events
        .sources(projectId, context.signal)
        .catch(() => []),
      eventCatalog: this.eventCatalog.get(projectId),
      eventTriggers: triggers,
      eventReceipts: triggers.flatMap(({ workflowId }) =>
        this.events.inbox
          .receipts(projectId, workflowId)
          .slice(-30)
          .map(({ event, ...receipt }) => ({
            ...receipt,
            eventId: event.eventId,
            name: event.name,
          })),
      ),
    };
  }

  async automationOverview(
    projectId: string,
    signal: AbortSignal,
  ): Promise<readonly AutomationOverviewEntry[]> {
    signal.throwIfAborted();
    const triggers = this.events.inbox.summaries(projectId);
    if (!triggers.length) return [];
    const sources = await this.events
      .sources(projectId, signal)
      .catch(() => []);
    signal.throwIfAborted();
    const names = new Map(sources.map(({ id, name }) => [id, name]));
    const titles = this.store.workflowTitles(projectId);
    return triggers.flatMap((trigger) => {
      const title = titles.get(trigger.workflowId);
      if (title === undefined) return [];
      const source = names.get(trigger.connectorId);
      const latest = trigger.latest;
      const state = trigger.paused
        ? "paused"
        : trigger.status === "unavailable" || !names.has(trigger.connectorId)
          ? "unavailable"
          : "active";
      return [
        {
          id: trigger.id,
          title,
          projectId,
          trigger: {
            kind: "mcp-event",
            event: trigger.name,
            ...(source ? { source } : {}),
          },
          target: { kind: "workflow-run" },
          ...(latest
            ? {
                latest: {
                  status:
                    latest.status === "completed" ? "succeeded" : latest.status,
                  at: latest.receivedAt,
                },
              }
            : {}),
          next: { kind: state === "active" ? "on-event" : "none" },
          state,
          manage: {
            owner: this.host.pluginId,
            workbenchId: WORKFLOW_WORKBENCH_ID,
            resource: trigger.workflowId,
          },
        } satisfies AutomationOverviewEntry,
      ];
    });
  }

  private async eventAction(
    action: string,
    value: Record<string, unknown>,
    context: ToolContext,
  ) {
    const projectId = context.projectId;
    const workflow = this.store.workflow(String(value.workflowId ?? ""));
    if (!projectId || !workflow || workflow.projectId !== projectId)
      throw new Error("Choose a saved workflow in the current project.");
    if (action === "eventCatalog" && typeof value.connectorId === "string") {
      const types = await this.events.types(
        projectId,
        value.connectorId,
        context.signal,
      );
      this.eventCatalog.set(projectId, {
        connectorId: value.connectorId,
        types,
      });
    } else if (
      action === "eventConfigure" &&
      typeof value.connectorId === "string" &&
      typeof value.name === "string"
    ) {
      await this.events.configure(
        {
          workflowId: workflow.id,
          projectId,
          connectorId: value.connectorId,
          name: value.name,
          arguments: asObject(value.arguments),
        },
        context.signal,
      );
    } else if (action === "eventPause" && typeof value.paused === "boolean") {
      await this.events.pause(projectId, workflow.id, value.paused);
    } else if (action === "eventRetry" && typeof value.eventId === "string") {
      await this.events.retry(projectId, workflow.id, value.eventId);
    } else if (action === "eventRemove") {
      await this.events.remove(projectId, workflow.id);
    } else {
      throw new Error("Choose a valid workflow event action.");
    }
    return { ok: true };
  }
  private newFlow(
    projectId: string | undefined,
    parentSessionId: string,
    graph: WorkflowGraph,
    selection: ModelSelection,
    options?: {
      toolCallId?: string;
      taskId?: string;
      workspacePath?: string;
      workspaceResource?: string;
    },
  ): FlowRecord {
    const now = new Date().toISOString();
    return {
      id: randomUUID(),
      ...(projectId ? { projectId } : {}),
      ...(options?.workspacePath
        ? { workspacePath: options.workspacePath }
        : {}),
      ...(options?.workspaceResource
        ? { workspaceResource: options.workspaceResource }
        : {}),
      parentSessionId,
      ...(options?.toolCallId ? { toolCallId: options.toolCallId } : {}),
      ...(options?.taskId ? { taskId: options.taskId } : {}),
      graph,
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
    if (!context.sessionId || !context.toolCallId || !this.scheduling.capture)
      throw new Error(
        "Open a current conversation before creating a workflow.",
      );
    let graph = normalizeGraph(input);
    const target = await this.scheduling.capture(context);
    const models = await this.modelOptions(context.projectId);
    const selection = resolveWorkflowNodeSelection(
      target.selection,
      {},
      models,
    );
    graph = await this.normalizeNodeModels(
      graph,
      selection,
      context.projectId,
      models,
    );
    const flow = this.newFlow(
      context.projectId,
      context.sessionId,
      graph,
      selection,
      {
        toolCallId: context.toolCallId,
        workspacePath: context.workspacePath,
        workspaceResource: target.workspaceResource,
      },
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
  snapshot(context: ToolContext, toolCallId?: string, projectWide = false) {
    const projectId = context.projectId;
    const flow = toolCallId
      ? this.store
          .flows(projectId, context.sessionId)
          .find((item) => item.toolCallId === toolCallId)
      : undefined;
    return {
      flow,
      flows: this.store.flows(
        projectId,
        projectWide ? undefined : context.sessionId,
      ),
      workflows: this.store.workflows(projectId),
      mode: this.store.mode(projectId, context.sessionId),
      pending: flow ? this.pending.has(flow.id) : false,
      active: flow ? this.runner.isActive(flow.id) : false,
    };
  }
  async options(context: ToolContext) {
    const emptyCatalog: ConversationExecutorCatalog = {
      items: [],
      managers: [],
      unavailable: [],
    };
    const [scheduling, executors] = await Promise.all([
      this.scheduling?.options?.(context.projectId).catch(() => undefined),
      this.host.services?.executors
        ?.call(
          "list",
          { projectId: context.projectId },
          {
            ...(context.projectId ? { projectId: context.projectId } : {}),
            signal: context.signal,
          },
        )
        .then((value) => value as ConversationExecutorCatalog)
        .catch(() => emptyCatalog),
    ]);
    return {
      models: scheduling?.models ?? [],
      executors: executors ?? emptyCatalog,
    };
  }
  private ownedFlow(
    id: string,
    context: ToolContext,
    projectWide = false,
  ): FlowRecord {
    const flow = this.store.flow(id);
    if (
      !flow ||
      flow.projectId !== context.projectId ||
      (!projectWide &&
        (context.sessionId
          ? flow.parentSessionId !== context.sessionId
          : !flow.taskId))
    )
      throw new Error("此工作流不属于当前会话。");
    return flow;
  }
  async act(
    input: Action,
    context: ToolContext,
    toolCallId?: string,
    projectWide = false,
  ): Promise<unknown> {
    const value = jsonValue(input.value);
    const action = input.action;
    if (action === "refresh") return { ok: true };
    if (projectWide && action.startsWith("event"))
      return this.changeWorkflow(() =>
        this.eventAction(action, value, context),
      );
    if (action === "toggleMode") {
      await this.store.setMode(
        context.projectId,
        context.sessionId,
        value.enabled === true,
      );
      this.host.invalidateUi?.(context.sessionId || undefined);
      return { enabled: value.enabled === true };
    }
    if (action === "createWorkflow")
      return this.changeWorkflow(() => this.saveWorkflow(value, context));
    if (
      action === "removeWorkflow" ||
      action === "runWorkflow" ||
      action === "updateWorkflow"
    )
      return this.changeWorkflow(() =>
        this.workflowAction(action, value, context),
      );
    const flowId = String(value.flowId ?? "");
    const flow = this.ownedFlow(flowId, context, projectWide);
    if (toolCallId && flow.toolCallId !== toolCallId)
      throw new Error("工具调用与工作流不匹配。");
    if (action === "openCanvas") {
      if (!this.host.panels) throw new Error("右侧面板暂不可用。");
      await this.host.panels.open("yomni.workflow.canvas", flow.id, context);
      return { ok: true };
    }
    if (action === "updateGraph") {
      if (flow.status !== "draft" || this.runner.isActive(flow.id))
        throw new Error("执行中的工作流不能编辑。");
      const graph = await this.normalizeNodeModels(
        normalizeGraph(value.graph),
        flow.selection,
        flow.projectId,
      );
      flow.graph = graph;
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
      if (!this.host.tasks) throw new Error("后台任务服务暂不可用。");
      const failed = flow.graph.nodes.find(
        (node) => flow.nodes[node.id]?.status === "failed",
      );
      this.host.tasks.start({
        context,
        title: `Resume ${flow.graph.title || "workflow"}`,
        run: async ({ signal }) => {
          await this.runner.run(
            flow.id,
            signal,
            failed?.id,
            typeof value.continuePrompt === "string"
              ? value.continuePrompt
              : "",
          );
        },
      });
      return { ok: true };
    }
    throw new Error("未知的工作流操作。");
  }
  private async saveWorkflow(
    value: Record<string, unknown>,
    context: ToolContext,
    existing?: WorkflowDefinition,
  ) {
    if (!this.scheduling?.target)
      throw new Error(
        "Workflow execution is unavailable. Re-enable the plugin and try again.",
      );
    const graph = normalizeGraph(value.graph);
    const models = await this.modelOptions(context.projectId);
    const binding =
      context.sessionId && this.host.services?.conversations
        ? ((await this.host.services.conversations.call(
            "get",
            { args: [context.sessionId] },
            {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              sessionId: context.sessionId,
              signal: context.signal,
            },
          )) as { workspaceBinding?: { resourceId?: string } } | null)
        : undefined;
    const workspaceResource =
      typeof value.workspaceResource === "string"
        ? value.workspaceResource
        : (binding?.workspaceBinding?.resourceId ??
          existing?.workspaceResource);
    const target = await this.scheduling.target(
      context.projectId,
      "",
      resolveWorkflowNodeSelection(
        asObject(value.selection) as unknown as ModelSelection,
        {},
        models,
      ),
      undefined,
      workspaceResource,
    );
    const timestamp = new Date().toISOString();
    const workflow: WorkflowDefinition = {
      ...existing,
      id: existing?.id ?? randomUUID(),
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.workspacePath
        ? { workspacePath: context.workspacePath }
        : {}),
      title:
        typeof value.title === "string" && value.title.trim()
          ? value.title.trim().slice(0, 120)
          : graph.title || "Workflow",
      graph: await this.normalizeNodeModels(
        graph,
        target.selection,
        context.projectId,
        models,
      ),
      ...(target.workspaceResource
        ? { workspaceResource: target.workspaceResource }
        : {}),
      selection: target.selection,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    await this.store.saveWorkflow(workflow);
    this.host.invalidateUi?.();
    return { id: workflow.id };
  }
  private async normalizeNodeModels(
    graph: WorkflowGraph,
    selection: ModelSelection,
    projectId: string | undefined,
    models?: readonly WorkflowModelOption[],
  ): Promise<WorkflowGraph> {
    if (!graph.nodes.some((node) => !node.kind || node.kind === "agent"))
      return graph;
    return normalizeWorkflowNodeSelections(
      graph,
      selection,
      models ?? (await this.modelOptions(projectId)),
    );
  }
  private async modelOptions(
    projectId: string | undefined,
  ): Promise<readonly WorkflowModelOption[]> {
    if (!this.scheduling?.options)
      throw new Error(
        "Workflow model options are unavailable. Re-enable the plugin and try again.",
      );
    return (await this.scheduling.options(projectId)).models;
  }
  private changeWorkflow<T>(change: () => Promise<T>): Promise<T> {
    const operation = this.workflowWrites.catch(() => {}).then(change);
    this.workflowWrites = operation;
    return operation;
  }
  private async workflowAction(
    action: string,
    value: Record<string, unknown>,
    context: ToolContext,
  ) {
    const workflow = this.store.workflow(String(value.workflowId ?? ""));
    if (!workflow || workflow.projectId !== context.projectId)
      throw new Error(
        "This workflow is unavailable. Refresh the workbench and try again.",
      );
    if (action === "removeWorkflow") {
      await this.store.removeWorkflow(workflow.id);
      if (workflow.projectId)
        await this.events.remove(workflow.projectId, workflow.id);
    } else if (action === "updateWorkflow") {
      return this.saveWorkflow(value, context, workflow);
    } else {
      if (!this.host.tasks)
        throw new Error(
          "Background execution is unavailable. Re-enable the plugin and try again.",
        );
      const flow = await this.saveRun(workflow);
      this.host.tasks.start({
        context,
        title: workflow.title,
        run: async ({ signal }) => {
          await this.runSavedFlow(flow, workflow.id, signal);
        },
      });
      this.host.invalidateUi?.();
      return { ok: true, flowId: flow.id };
    }
    this.host.invalidateUi?.();
    return { ok: true };
  }

  private async saveRun(workflow: WorkflowDefinition, event?: WorkflowEvent) {
    const flow = this.newFlow(
      workflow.projectId,
      "",
      normalizeGraph(workflow.graph),
      workflow.selection,
      {
        taskId: workflow.id,
        workspacePath: workflow.workspacePath,
        workspaceResource: workflow.workspaceResource,
      },
    );
    if (event) flow.eventInput = event;
    await this.store.saveFlow(flow);
    workflow.lastFlowId = flow.id;
    workflow.lastRunAt = flow.createdAt;
    workflow.runCount = (workflow.runCount ?? 0) + 1;
    delete workflow.lastError;
    workflow.updatedAt = flow.createdAt;
    await this.store.saveWorkflow(workflow);
    this.savedFlows.set(flow.id, workflow.id);
    return flow;
  }

  private async runEvent(
    receipt: WorkflowEventReceipt,
    source: AbortSignal,
    execution: AbortSignal,
  ) {
    const flow = await this.changeWorkflow(async () => {
      if (
        source.aborted ||
        [...this.savedFlows.values()].includes(receipt.workflowId)
      )
        return undefined;
      const workflow = this.store.workflow(receipt.workflowId);
      if (!workflow || workflow.projectId !== receipt.projectId)
        return undefined;
      return this.saveRun(workflow, receipt.event);
    });
    if (!flow) return undefined;
    try {
      await this.events.inbox.linkRun(
        receipt.triggerId,
        receipt.event.eventId,
        flow.id,
      );
    } catch (error) {
      this.savedFlows.delete(flow.id);
      flow.status = "cancelled";
      await this.store.saveFlow(flow);
      throw error;
    }
    if (!source.aborted)
      return {
        flowId: flow.id,
        success: await this.runSavedFlow(flow, receipt.workflowId, execution),
      };
    this.savedFlows.delete(flow.id);
    flow.status = "cancelled";
    await this.store.saveFlow(flow);
    return undefined;
  }

  private async runSavedFlow(
    flow: FlowRecord,
    workflowId: string,
    signal: AbortSignal,
  ) {
    let error: string | undefined;
    try {
      const outcome = await this.runner.run(flow.id, signal);
      if (!outcome.success)
        error = outcome.failedNode?.error ?? "Workflow did not complete";
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      const current = this.store.flow(flow.id) ?? flow;
      current.status = "failed";
      current.error = error;
      await this.store.saveFlow(current);
    } finally {
      this.savedFlows.delete(flow.id);
      await this.changeWorkflow(async () => {
        const current = this.store.workflow(workflowId);
        if (current?.lastFlowId === flow.id) {
          current.lastError = error;
          current.updatedAt = new Date().toISOString();
          await this.store.saveWorkflow(current);
        }
      });
      this.host.invalidateUi?.();
    }
    return error === undefined;
  }
}
