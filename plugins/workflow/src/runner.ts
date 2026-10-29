import type {
  PluginContext,
  PluginSchedulingApi,
  ProcessReadResult,
  ProcessSnapshot,
  ScheduledRunTarget,
} from "@anypal/contracts";
import {
  buildNodePrompt,
  selectConditionBranch,
  handoffFrom,
  topologicalOrder,
  validateContextMode,
  type WorkflowNode,
} from "./graph";
import type { FlowRecord, NodeState } from "./store";
import { WorkflowStore } from "./store";
import {
  resolveWorkflowNodeSelection,
  type WorkflowModelOption,
} from "./model-selection";

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    function done() {
      signal.removeEventListener("abort", abort);
      resolve();
    }
    signal.addEventListener("abort", abort, { once: true });
  });

export interface WorkflowOutcome {
  success: boolean;
  flowId: string;
  summary: {
    nodeId: string;
    label: string;
    status: string;
    conversationId?: string;
    handoff?: string;
    error?: string;
  }[];
  failedNode?: {
    flowId: string;
    nodeId: string;
    label: string;
    error: string;
    conversationId?: string;
  };
  resumable?: boolean;
}

export class WorkflowRunner {
  private active = new Map<string, Promise<WorkflowOutcome>>();
  private controllers = new Map<string, AbortController>();
  constructor(
    private readonly host: PluginContext,
    private readonly store: WorkflowStore,
  ) {}

  isActive(id: string): boolean {
    return this.active.has(id);
  }

  run(
    flowId: string,
    parentSignal: AbortSignal,
    resumeNodeId?: string,
    continuePrompt = "",
  ): Promise<WorkflowOutcome> {
    const existing = this.active.get(flowId);
    if (existing) return existing;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.host.signal,
      parentSignal,
      controller.signal,
    ]);
    const operation = this.execute(
      flowId,
      signal,
      resumeNodeId,
      continuePrompt,
    ).finally(() => {
      this.active.delete(flowId);
      this.controllers.delete(flowId);
    });
    this.controllers.set(flowId, controller);
    this.active.set(flowId, operation);
    return operation;
  }

  async stop(flowId: string): Promise<void> {
    this.controllers.get(flowId)?.abort(new Error("Workflow stopped"));
    const flow = this.store.flow(flowId);
    if (!flow || !this.host.scheduling) return;
    await Promise.allSettled(
      Object.values(flow.nodes)
        .filter(
          (node) => node.status === "running" && node.target && node.runId,
        )
        .map((node) => this.host.scheduling!.stop!(node.target!, node.runId!)),
    );
  }

  private async execute(
    flowId: string,
    signal: AbortSignal,
    resumeNodeId?: string,
    continuePrompt = "",
  ): Promise<WorkflowOutcome> {
    const flow = this.store.flow(flowId);
    const runs = this.host.scheduling;
    if (!flow || !runs?.prepare || !runs.start || !runs.snapshot)
      throw new Error("工作流运行服务暂不可用，请检查插件权限。");
    if (flow.status === "completed") return this.outcome(flow);
    validateContextMode(flow.graph, flow.contextMode);
    const order = topologicalOrder(flow.graph);
    const byId = new Map(flow.graph.nodes.map((node) => [node.id, node]));
    let firstFailure: { id: string; error: string } | undefined;
    const completedOutputs = new Map<string, string>();
    for (const [id, state] of Object.entries(flow.nodes)) {
      if (state.status === "completed")
        completedOutputs.set(id, state.handoff ?? "");
      else if (
        state.status === "running" ||
        state.status === "scheduled" ||
        (id === resumeNodeId && state.status === "failed") ||
        (resumeNodeId !== undefined && state.status === "skipped")
      )
        flow.nodes[id] = { ...state, status: "pending" };
    }
    flow.status = "running";
    delete flow.error;
    await this.persist(flow);
    const tasks = new Map<string, Promise<void>>();
    let modelOptions: Promise<readonly WorkflowModelOption[]> | undefined;
    const models = () =>
      (modelOptions ??= runs.options
        ? runs.options(flow.projectId).then((options) => options.models)
        : Promise.reject(
            new Error(
              "Workflow model options are unavailable. Re-enable the plugin and try again.",
            ),
          ));
    const sharedOrder = flow.contextMode === "shared" ? order : [];
    const runNode = (node: WorkflowNode): Promise<void> => {
      const task = (async () => {
        const predecessors = flow.graph.edges.filter(
          (edge) => edge.target === node.id,
        );
        const sharedIndex = sharedOrder.indexOf(node.id);
        const dependencies = new Set(predecessors.map((edge) => edge.source));
        if (sharedIndex > 0) dependencies.add(sharedOrder[sharedIndex - 1]!);
        await Promise.all([...dependencies].map((id) => tasks.get(id)));
        if (
          signal.aborted ||
          firstFailure ||
          flow.nodes[node.id]?.status === "completed"
        )
          return;
        const activeEdges = predecessors.filter((edge) => {
          const source = flow.nodes[edge.source];
          return (
            source?.status === "completed" &&
            (edge.when === undefined ||
              (source.branchId ?? String(source.branchResult)) === edge.when)
          );
        });
        if (predecessors.length && !activeEdges.length) {
          flow.nodes[node.id] = {
            ...flow.nodes[node.id],
            status: "skipped",
            finishedAt: new Date().toISOString(),
          };
          await this.persist(flow);
          return;
        }
        const due = activeEdges.reduce((latest, edge) => {
          const finished = flow.nodes[edge.source]?.finishedAt;
          return Math.max(
            latest,
            finished ? Date.parse(finished) + edge.delayMs : 0,
          );
        }, 0);
        if (due > Date.now()) {
          flow.nodes[node.id] = {
            ...flow.nodes[node.id],
            status: "scheduled",
            dueAt: new Date(due).toISOString(),
          };
          await this.persist(flow);
          while (due > Date.now())
            await sleep(Math.min(due - Date.now(), 60_000), signal);
        }
        if (signal.aborted || firstFailure) return;
        try {
          await this.executeNode(
            flow,
            node,
            completedOutputs,
            runs,
            signal,
            models,
            node.id === resumeNodeId ? continuePrompt : undefined,
          );
          completedOutputs.set(node.id, flow.nodes[node.id]?.handoff ?? "");
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          flow.nodes[node.id] = {
            ...flow.nodes[node.id],
            status: "failed",
            error: message,
            finishedAt: new Date().toISOString(),
          };
          if (!firstFailure) firstFailure = { id: node.id, error: message };
          await this.persist(flow);
        }
      })();
      tasks.set(node.id, task);
      return task;
    };
    // Each node's promise waits for direct predecessors. Roots start together.
    for (const id of order) runNode(byId.get(id)!);
    await Promise.allSettled(tasks.values());
    if (signal.aborted) {
      flow.status = "cancelled";
      flow.error = "工作流已停止";
    } else if (firstFailure) {
      flow.status = "failed";
      flow.error = firstFailure.error;
    } else {
      flow.status = "completed";
    }
    for (const state of Object.values(flow.nodes))
      if (
        ["pending", "scheduled"].includes(state.status) &&
        flow.status !== "completed"
      )
        state.status = "cancelled";
    await this.persist(flow);
    return this.outcome(flow);
  }

  private async executeNode(
    flow: FlowRecord,
    node: WorkflowNode,
    outputs: ReadonlyMap<string, string>,
    runs: PluginSchedulingApi,
    signal: AbortSignal,
    models: () => Promise<readonly WorkflowModelOption[]>,
    resumePrompt?: string,
  ): Promise<void> {
    signal.throwIfAborted();
    const state = flow.nodes[node.id] ?? { status: "pending" as const };
    if (node.kind === "trigger") {
      flow.nodes[node.id] = {
        status: "completed",
        finishedAt: new Date().toISOString(),
      };
      await this.persist(flow);
      return;
    }
    if (node.kind === "condition") {
      const sourceId = flow.graph.edges.find(
        (edge) => edge.target === node.id,
      )!.source;
      const sourceState = flow.nodes[sourceId]!;
      const branchId = selectConditionBranch(node.condition!, sourceState);
      const match = branchId === "true";
      const sourceLabel =
        flow.graph.nodes.find((item) => item.id === sourceId)?.label ??
        sourceId;
      flow.nodes[node.id] = {
        ...state,
        status: "completed",
        branchId,
        branchResult:
          branchId === "true" || branchId === "false" ? match : undefined,
        output: branchId,
        handoff: [
          `命中分支：${branchId}`,
          `${sourceLabel} 的结果：\n${sourceState.handoff ?? sourceState.output ?? ""}`,
        ]
          .join("\n\n")
          .slice(-20_000),
        error: undefined,
        finishedAt: new Date().toISOString(),
      };
      await this.persist(flow);
      return;
    }
    if (node.kind === "script") {
      await this.executeScript(flow, node, state, signal);
      return;
    }
    const basePrompt = buildNodePrompt(
      flow.graph,
      node,
      outputs,
      flow.contextMode,
    );
    const guidance = resumePrompt?.trim();
    const prompt = guidance
      ? `${basePrompt}\n\n## 用户续跑说明\n\n${guidance}`
      : basePrompt;
    const taskPrompt = `${prompt}\n\nAfter completing the task, summarize the outcome and verification in a concise <handoff> document for successor nodes.`;
    let target: ScheduledRunTarget;
    let started: { runId: string };
    if (resumePrompt !== undefined && state.target && state.runId) {
      const previous = await runs.snapshot!(state.target, state.runId);
      if (previous.outcome === "completed") {
        const output = previous.text;
        flow.nodes[node.id] = {
          ...state,
          status: "completed",
          output: output.slice(-20_000),
          handoff: handoffFrom(output).slice(-20_000),
          ...(previous.metrics
            ? {
                usage: {
                  inputTokens: previous.metrics.usage.inputTokens,
                  outputTokens: previous.metrics.usage.outputTokens,
                  source: previous.metrics.usageSource,
                },
              }
            : {}),
          finishedAt: new Date().toISOString(),
        };
        await this.persist(flow);
        return;
      }
    }
    if (resumePrompt !== undefined && state.target && state.runId) {
      target = state.target;
      started = await runs.start(
        target,
        taskPrompt,
        signal,
        node.executor ? { executor: node.executor } : undefined,
      );
    } else if (flow.contextMode === "shared") {
      const existing = Object.values(flow.nodes).find(
        (item) => item.target,
      )?.target;
      target =
        existing ??
        (await runs.prepare!(
          {
            projectId: flow.projectId,
            sessionId: "",
            selection: resolveWorkflowNodeSelection(
              flow.selection,
              node,
              await models(),
              "shared",
            ),
          },
          flow.graph.title || "工作流",
          true,
          {
            taskId: flow.taskId ?? flow.id,
            workbenchId: "pal.workflow.workbench",
            conversationMode: "native",
            presentation: {
              label: "Workflow node",
              locales: { "zh-CN": { title: "工作流节点" } },
              icon: "workflow",
              panel: { id: "pal.workflow.canvas", resource: flow.id },
            },
          },
        ));
      started = await runs.start(
        target,
        taskPrompt,
        signal,
        node.executor ? { executor: node.executor } : undefined,
      );
    } else {
      const selection = resolveWorkflowNodeSelection(
        flow.selection,
        node,
        await models(),
        flow.contextMode,
      );
      target = await runs.prepare!(
        { projectId: flow.projectId, sessionId: "", selection },
        node.label,
        true,
        {
          taskId: flow.taskId ?? flow.id,
          workbenchId: "pal.workflow.workbench",
          conversationMode: "native",
          presentation: {
            label: "Workflow node",
            locales: { "zh-CN": { title: "工作流节点" } },
            icon: "workflow",
            panel: { id: "pal.workflow.canvas", resource: flow.id },
          },
        },
      );
      started = await runs.start(
        target,
        taskPrompt,
        signal,
        node.executor ? { executor: node.executor } : undefined,
      );
    }
    flow.nodes[node.id] = {
      ...state,
      status: "running",
      target,
      sessionId: target.sessionId,
      runId: started.runId,
      startedAt: new Date().toISOString(),
    };
    await this.persist(flow);
    while (true) {
      signal.throwIfAborted();
      const snapshot = await runs.snapshot!(target, started.runId);
      if (snapshot.outcome === "running") {
        await sleep(1000, signal);
        continue;
      }
      if (snapshot.outcome === "completed") {
        const output = snapshot.text;
        flow.nodes[node.id] = {
          ...flow.nodes[node.id],
          status: "completed",
          output: output.slice(-20_000),
          handoff: handoffFrom(output).slice(-20_000),
          ...(snapshot.metrics
            ? {
                usage: {
                  inputTokens: snapshot.metrics.usage.inputTokens,
                  outputTokens: snapshot.metrics.usage.outputTokens,
                  source: snapshot.metrics.usageSource,
                },
              }
            : {}),
          finishedAt: new Date().toISOString(),
        };
        await this.persist(flow);
        return;
      }
      throw new Error(`节点未完成：${snapshot.outcome}`);
    }
  }

  private async executeScript(
    flow: FlowRecord,
    node: WorkflowNode,
    state: NodeState,
    signal: AbortSignal,
  ): Promise<void> {
    if (!node.script || !this.host.command || !this.host.runBackground)
      throw new Error("脚本运行服务暂不可用，请检查插件权限。");
    const workspacePath = flow.workspacePath;
    if (!workspacePath)
      throw new Error(
        "工作流没有绑定工作目录，请在项目中重新创建或更新工作流。",
      );
    flow.nodes[node.id] = {
      ...state,
      status: "running",
      startedAt: new Date().toISOString(),
    };
    await this.persist(flow);
    const script = node.script;
    const context = {
      projectId: flow.projectId,
      sessionId: flow.parentSessionId,
      workspacePath,
      runId: `workflow-${flow.id}-${node.id}`,
      signal,
      label: `运行脚本：${node.label}`,
    };
    const result = await new Promise<{
      stdout: string;
      stderr: string;
      exitCode: number | null;
      reason?: string;
    }>((resolve, reject) => {
      this.host.runBackground!(context, async (backgroundSignal) => {
        try {
          const command = this.host.command!(context);
          const started = (await command.execute("pal.process.start", {
            mode: "pipe",
            executable: script.executable,
            args: script.args,
            cwd: workspacePath,
            scope: context.sessionId ? "session" : "project",
            lifetime: "request",
            timeoutMs: script.timeoutMs,
            maxBufferChars: 1024 * 1024,
          })) as ProcessSnapshot;
          let cursor = started.baseCursor;
          let stdout = "",
            stderr = "";
          const stop = () => {
            void command
              .execute("pal.process.stop", { processId: started.processId })
              .catch(() => {});
          };
          backgroundSignal.addEventListener("abort", stop, { once: true });
          signal.addEventListener("abort", stop, { once: true });
          try {
            while (true) {
              backgroundSignal.throwIfAborted();
              signal.throwIfAborted();
              const read = (await command.execute("pal.process.read", {
                processId: started.processId,
                cursor,
                maxChars: 65536,
                waitMs: 1000,
              })) as ProcessReadResult;
              if (read.lostOutput)
                throw new Error("脚本输出超出缓冲区，请减少输出量。");
              cursor = read.nextCursor;
              for (const chunk of read.chunks) {
                if (chunk.stream === "stderr") stderr += chunk.data;
                else stdout += chunk.data;
              }
              if (stdout.length + stderr.length > 200_000)
                throw new Error("脚本输出超过 20 万字符上限。");
              if (read.status === "exited" && !read.hasMore) {
                resolve({
                  stdout,
                  stderr,
                  exitCode: read.exit?.code ?? null,
                  reason: read.exit?.reason,
                });
                return;
              }
            }
          } finally {
            backgroundSignal.removeEventListener("abort", stop);
            signal.removeEventListener("abort", stop);
            await command
              .execute("pal.process.release", { processId: started.processId })
              .catch(() => {});
          }
        } catch (error) {
          reject(error);
        }
      });
    });
    const handoff = [
      `程序：${script.executable} ${script.args.join(" ")}`,
      `退出码：${result.exitCode ?? "无"}${result.reason ? `（${result.reason}）` : ""}`,
      result.stdout ? `标准输出：\n${result.stdout}` : "",
      result.stderr ? `错误输出：\n${result.stderr}` : "",
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(-20_000);
    flow.nodes[node.id] = {
      ...flow.nodes[node.id],
      output: result.stdout.slice(-20_000),
      stderr: result.stderr.slice(-20_000),
      exitCode: result.exitCode,
      handoff,
      finishedAt: new Date().toISOString(),
      status:
        result.exitCode === 0 ||
        (result.exitCode !== null && script.continueOnNonZero)
          ? "completed"
          : "failed",
      error: undefined,
    };
    await this.persist(flow);
    if (
      result.exitCode === null ||
      (result.exitCode !== 0 && !script.continueOnNonZero)
    )
      throw new Error(
        `脚本退出码 ${result.exitCode ?? "未知"}${result.reason ? `：${result.reason}` : ""}`,
      );
  }

  private async persist(flow: FlowRecord): Promise<void> {
    flow.updatedAt = new Date().toISOString();
    await this.store.saveFlow(flow);
    this.host.invalidateUi?.(flow.parentSessionId || undefined);
    for (const sessionId of new Set(
      Object.values(flow.nodes)
        .map((node) => node.sessionId)
        .filter((id): id is string => !!id && id !== flow.parentSessionId),
    ))
      this.host.invalidateUi?.(sessionId);
  }

  private outcome(flow: FlowRecord): WorkflowOutcome {
    const failed = flow.graph.nodes.find(
      (node) => flow.nodes[node.id]?.status === "failed",
    );
    const result: WorkflowOutcome = {
      success: flow.status === "completed",
      flowId: flow.id,
      summary: flow.graph.nodes.map((node) => {
        const state: NodeState = flow.nodes[node.id] ?? { status: "pending" };
        return {
          nodeId: node.id,
          label: node.label,
          status: state.status,
          ...(state.sessionId ? { conversationId: state.sessionId } : {}),
          ...(state.handoff ? { handoff: state.handoff } : {}),
          ...(state.error ? { error: state.error } : {}),
        };
      }),
    };
    if (failed) {
      const state = flow.nodes[failed.id]!;
      result.failedNode = {
        flowId: flow.id,
        nodeId: failed.id,
        label: failed.label,
        error: state.error ?? "节点未完成",
        ...(state.sessionId ? { conversationId: state.sessionId } : {}),
      };
      result.resumable =
        failed.kind === "script" || Boolean(state.target && state.runId);
    }
    return result;
  }
}
