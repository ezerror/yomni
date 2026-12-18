import { createHash } from "node:crypto";
import type {
  OrchestrationAction,
  OrchestrationBinding,
  OrchestrationDispatch,
  OrchestrationOutcome,
  OrchestrationSnapshot,
  OrchestrationTask,
} from "../shared/orchestration.ts";
import type { OrchestrationExecution } from "./orchestration-execution.ts";
import {
  OrchestrationPeers,
  type PeerCall,
  type TeamScope,
} from "./orchestration-peers.ts";
import { OrchestrationStore } from "./orchestration-store.ts";

type Control =
  | OrchestrationAction
  | { type: "stop"; taskId: string; requestId?: string };
type Execution = Pick<
  OrchestrationExecution,
  | "launch"
  | "binding"
  | "inspect"
  | "deliver"
  | "deliverCoordinator"
  | "stop"
  | "reopenTerminal"
  | "transcript"
>;
interface PeerStatus {
  status: OrchestrationTask["status"];
  awaitingInput?: boolean;
  body?: string;
  events: { id: string; body: string; kind: "question" | "message" }[];
  more: boolean;
}
const active = (d: OrchestrationDispatch) =>
  d.status === "running" || d.status === "starting" || d.status === "unknown";
const stableId = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const remoteRef = (id: string) => "peer-" + id;

// Only the selected prerequisites and decisions for this task travel with an assignment.
function workerInstructions(
  state: OrchestrationSnapshot,
  task: OrchestrationTask,
): string {
  const notes: string[] = [];
  for (const gate of state.gates) {
    if (gate.taskId === task.id && gate.status === "resolved")
      notes.push(
        `Decision: ${gate.question.slice(0, 240)}\n${gate.resolution?.slice(0, 4000) ?? ""}`,
      );
  }
  for (const id of task.deps) {
    const prerequisite = state.tasks.find((row) => row.id === id);
    const result = state.dispatches.find(
      (row) => row.id === prerequisite?.currentDispatchId,
    );
    if (prerequisite && result?.status === "succeeded")
      notes.push(
        `Result from ${prerequisite.title.slice(0, 240)}:\n${result.body?.slice(0, 4000) ?? ""}`,
      );
  }
  if (!notes.length) return task.spec;
  const context = `\n\nTask context\n${notes.join("\n\n")}`;
  return task.spec + context.slice(0, 32000);
}

export class OrchestrationService {
  readonly store: OrchestrationStore;
  readonly peers: OrchestrationPeers;
  readonly execution: Execution;
  private timer?: ReturnType<typeof setTimeout>;
  private tick?: Promise<void>;
  private closed = false;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly activeScopes = new Map<string, TeamScope>();

  constructor(directory: string, execution: Execution) {
    this.execution = execution;
    this.store = new OrchestrationStore(directory);
    this.peers = new OrchestrationPeers(directory, (scope, grant, call) =>
      this.inbound(scope, grant, call),
    );
  }
  async load() {
    await this.store.load();
    await this.peers.load();
    const observe = (projectId: string, sessionId: string) => {
      this.activeScopes.set(stableId(projectId, sessionId), {
        projectId,
        sessionId,
      });
      if (!this.tick) this.schedule(0);
    };
    for (const scope of this.store.listScopes())
      observe(scope.projectId, scope.sessionId);
    this.store.subscribe(observe);
  }
  private schedule(delay: number) {
    if (this.closed || this.timer || !this.activeScopes.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.tick = this.refreshAll()
        .catch((error) =>
          console.warn("Orchestration reconciliation failed", error),
        )
        .finally(() => {
          this.tick = undefined;
          this.schedule(2500);
        });
    }, delay);
    this.timer.unref();
  }
  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    await this.tick;
    await Promise.allSettled(this.inFlight.values());
    await this.peers.close();
    this.store.close();
  }
  snapshot(scope: TeamScope) {
    return this.store.snapshot(scope.projectId, scope.sessionId);
  }
  private write(scope: TeamScope, action: OrchestrationAction) {
    return this.store.mutate(scope.projectId, scope.sessionId, action);
  }
  async roles(scope: TeamScope) {
    // Listing roles only needs the team binding, never full tool outputs or a history hash.
    const { roles } = await this.execution.binding(
      scope.projectId,
      scope.sessionId,
      "getForDisplay",
    );
    return roles.map(({ id, name }) => ({ id, name }));
  }
  async mutate(scope: TeamScope, action: Control, fromUi = false) {
    const roles = await this.roles(scope);
    const state = this.snapshot(scope);
    switch (action.type) {
      case "createTask": {
        if (action.source) throw new Error("Invalid task source.");
        const { target } = action;
        if (
          target?.kind === "peer" &&
          (typeof action.title !== "string" ||
            typeof action.spec !== "string" ||
            action.title.length > 240 ||
            action.spec.length > 100000)
        )
          throw new Error(
            "Use a remote task title of up to 240 characters and instructions of up to 100,000 characters.",
          );
        const available =
          target?.kind === "peer"
            ? (this.peers.view(scope).peers.find((p) => p.id === target.peerId)
                ?.roles ?? [])
            : roles;
        const role =
          target?.roleId ??
          (available.length === 1 ? available[0].id : undefined);
        if (!role || !available.some((r) => r.id === role))
          throw new Error("Choose a member of the execution team.");
        return this.write(scope, {
          ...action,
          target: {
            kind: "local",
            mode: "chat",
            worktree: "current",
            ...target,
            roleId: role,
          },
        });
      }
      case "start":
      case "retry": {
        const task = state.tasks.find((t) => t.id === action.taskId);
        if (task?.source && action.type === "retry")
          throw new Error("Retry this assignment from the sending team.");
        if (task?.source && !fromUi)
          throw new Error(
            "Accept this incoming assignment in the receiving team.",
          );
        if (
          state.dispatches.filter(active).length >= 4 &&
          !state.dispatches.some(
            (d) => d.requestId && d.requestId === action.requestId,
          )
        )
          throw new Error(
            "Four workers are active. Wait for a worker to finish.",
          );
        const started = await this.write(scope, action);
        const id = started.tasks.find(
          (t) => t.id === action.taskId,
        )?.currentDispatchId;
        if (id) void this.sync(scope, id).catch(() => {});
        return this.snapshot(scope);
      }
      case "stop": {
        const task = state.tasks.find((t) => t.id === action.taskId);
        if (!task) throw new Error("Choose a task in this team.");
        if (!task.currentDispatchId)
          return this.write(scope, {
            type: "cancelTask",
            taskId: task.id,
            body: "Cancelled before dispatch.",
          });
        await this.write(scope, {
          type: "requestStop",
          dispatchId: task.currentDispatchId,
        });
        void this.sync(scope, task.currentDispatchId).catch(() => {});
        return this.snapshot(scope);
      }
      case "createRun":
      case "openGate":
      case "resolveGate":
      case "ack":
        return this.write(scope, action);
      case "answer": {
        const question = state.messages.find((m) => m.id === action.messageId);
        if (state.tasks.find((t) => t.id === question?.taskId)?.source)
          throw new Error("Answer this question in the sending team.");
        return this.write(scope, action);
      }
      case "send":
        if (action.to === "coordinator")
          throw new Error("Choose the worker as recipient.");
        return this.write(scope, action);
      default:
        throw new Error("This operation is reserved for the executing worker.");
    }
  }
  async open(scope: TeamScope, taskId: string) {
    await this.roles(scope);
    const state = this.snapshot(scope);
    const task = state.tasks.find((t) => t.id === taskId);
    const dispatch = state.dispatches.find(
      (d) => d.id === task?.currentDispatchId,
    );
    if (!dispatch || !dispatch.binding) return {};
    if (dispatch.target.kind === "peer") {
      const transcript = await this.peers.call(scope, dispatch.target.peerId!, {
        op: "transcript",
        dispatchId: dispatch.id,
      });
      return { transcript };
    }
    // Task links always follow the latest attempt, including after a retry.
    if (dispatch.target.mode === "terminal") {
      await this.execution.reopenTerminal(dispatch.id);
      return {};
    }
    return { sessionId: dispatch.binding.sessionId };
  }
  async worker(
    scope: TeamScope,
    input: {
      type: "ask" | "send" | "report";
      body: string;
      outcome?: OrchestrationOutcome;
    },
    requestId: string,
  ) {
    const owned = this.store.findDispatchBySession(
      scope.projectId,
      scope.sessionId,
    );
    if (
      !owned ||
      !active(owned.dispatch) ||
      owned.task.currentDispatchId !== owned.dispatch.id
    )
      throw new Error("This session has no active assignment.");
    const common = {
      dispatchId: owned.dispatch.id,
      body: input.body,
      requestId,
    };
    if (input.type === "report") {
      if (input.outcome !== "succeeded" && input.outcome !== "failed")
        throw new Error("Choose a worker outcome.");
      await this.write(owned, {
        ...common,
        type: "report",
        outcome: input.outcome,
      });
    } else if (input.type === "ask") {
      await this.write(owned, { ...common, type: "ask" });
    } else if (input.type === "send") {
      await this.write(owned, { ...common, type: "send", to: "coordinator" });
    } else throw new Error("Unknown worker event.");
    return { accepted: true };
  }
  private async inbound(
    scope: TeamScope,
    grant: string,
    call: PeerCall,
  ): Promise<unknown> {
    if (call.op === "hello") return { roles: await this.roles(scope) };
    const taskId = stableId("incoming", grant, call.dispatchId);
    let state = this.snapshot(scope);
    if (call.op === "submit") {
      const runId = stableId("paired-run", grant);
      if (!state.tasks.some((t) => t.id === taskId)) {
        const roles = await this.roles(scope);
        if (!roles.some((r) => r.id === call.roleId))
          throw new Error("Choose an available receiving role.");
      }
      await this.write(scope, {
        type: "createRun",
        id: runId,
        title: "Incoming assignments",
        requestId: runId,
      });
      state = await this.write(scope, {
        type: "createTask",
        id: taskId,
        runId,
        title: call.title,
        spec: call.spec,
        target: {
          kind: "local",
          roleId: call.roleId,
          worktree: call.worktree,
          mode: call.mode,
        },
        source: { grantId: grant, dispatchId: call.dispatchId },
        requestId: taskId,
      });
    }
    let task = state.tasks.find(
      (t) =>
        t.id === taskId &&
        t.source?.grantId === grant &&
        t.source.dispatchId === call.dispatchId,
    );
    if (!task) throw new Error("Assignment not received.");
    const current = task.currentDispatchId;
    if (call.op === "transcript")
      return current ? this.execution.transcript(current) : [];
    if (
      call.op === "stop" &&
      !["cancelled", "completed", "failed"].includes(task.status)
    ) {
      if (current)
        await this.write(scope, { type: "requestStop", dispatchId: current });
      else
        await this.write(scope, {
          type: "cancelTask",
          taskId,
          body: "The sending team cancelled this assignment.",
        });
    }
    if (call.op === "answer") {
      const q = state.messages.find(
        (m) =>
          stableId(call.dispatchId, m.id) === call.messageId &&
          m.dispatchId === current &&
          m.kind === "question",
      );
      if (!q) throw new Error("Question is outside this assignment.");
      await this.write(scope, {
        type: "answer",
        messageId: q.id,
        body: call.body,
        requestId: stableId("peer-answer", taskId, q.id),
      });
    }
    if (call.op === "message") {
      if (!current)
        throw new Error(
          "Waiting for the receiving team to accept this assignment.",
        );
      const messageId = stableId("peer-message", taskId, call.messageId);
      await this.write(scope, {
        type: "send",
        id: messageId,
        dispatchId: current,
        body: call.body,
        to: "worker",
        requestId: messageId,
      });
    }
    state = this.snapshot(scope);
    task = state.tasks.find((t) => t.id === taskId)!;
    const d = state.dispatches.find((d) => d.id === task!.currentDispatchId);
    const messages = state.messages.filter(
      (m) =>
        m.dispatchId === d?.id &&
        m.to === "coordinator" &&
        (m.kind === "question" || m.kind === "message"),
    );
    const offset =
      call.op === "status" || call.op === "stop" ? (call.after ?? 0) : 0;
    const events = messages.slice(offset, offset + 4).map((m) => ({
      id: m.id,
      kind: m.kind as "question" | "message",
      body: m.body.slice(0, 32000),
    }));
    return {
      status: task.status,
      awaitingInput: d?.awaitingInput,
      body: d?.body?.slice(0, 32000) ?? task.body,
      events,
      more: offset + events.length < messages.length,
    } satisfies PeerStatus;
  }
  private async sync(scope: TeamScope, dispatchId: string) {
    const key = stableId(scope.projectId, scope.sessionId, dispatchId);
    const current = this.inFlight.get(key);
    if (current) return current;
    const work = this.reconcile(scope, dispatchId).finally(() =>
      this.inFlight.delete(key),
    );
    this.inFlight.set(key, work);
    return work;
  }
  private async reconcile(scope: TeamScope, id: string) {
    const state = this.snapshot(scope);
    const d = state.dispatches.find((d) => d.id === id);
    if (!d || !active(d)) return;
    const task = state.tasks.find((t) => t.currentDispatchId === id)!;
    const bind = async (binding: OrchestrationBinding) => {
      await this.write(scope, { type: "bind", dispatchId: id, binding });
    };
    try {
      if (d.target.kind === "peer") {
        await this.refreshPeer(scope, d, task, state);
        return;
      }
      if (!d.binding?.runId && !d.stopRequested) {
        // The adapter journals preparation under this exact dispatch before a worker can run.
        const binding = await this.execution.launch(
          {
            dispatchId: id,
            projectId: scope.projectId,
            coordinatorSessionId: scope.sessionId,
            title: task.title,
            task: workerInstructions(state, task),
            worktree: d.target.worktree,
            mode: d.target.mode,
            roleId: d.target.roleId,
          },
          bind,
        );
        if (active(this.snapshot(scope).dispatches.find((v) => v.id === id)!))
          await bind(binding);
      }
      if (d.stopRequested) await this.execution.stop(id);
      const observed = await this.execution.inspect(id);
      if (
        observed.outcome === "running" &&
        !!d.awaitingInput !== !!observed.waitingForInput
      )
        await this.write(scope, {
          type: "awaitingInput",
          dispatchId: id,
          value: !!observed.waitingForInput,
        });
      if (observed.outcome === "unknown") {
        await this.write(scope, {
          type: "unknown",
          dispatchId: id,
          body: "Waiting for the execution host to confirm worker status.",
        });
      } else if (observed.outcome === "running") {
        if (observed.binding && d.status === "unknown")
          await bind(observed.binding);
      } else {
        const latest = this.snapshot(scope);
        const waiting = latest.messages.some(
          (m) =>
            m.dispatchId === id &&
            ((m.kind === "question" && !m.answeredBy) ||
              (m.kind === "answer" && !m.deliveredAt)),
        );
        if (!waiting || observed.outcome !== "succeeded" || d.stopRequested)
          await this.write(scope, {
            type: "report",
            dispatchId: id,
            outcome: observed.outcome,
            body: observed.body || observed.outcome,
          });
      }
    } catch (error) {
      if (d.status !== "unknown")
        console.warn(
          "Could not reconcile an orchestration dispatch",
          id,
          error instanceof Error ? error.message : "Unknown execution error",
        );
      const latest = this.snapshot(scope).dispatches.find((v) => v.id === id);
      if (latest && active(latest))
        await this.write(scope, {
          type: "unknown",
          dispatchId: id,
          body: "Waiting for the execution host to confirm worker status.",
        });
    }
  }
  private async refreshPeer(
    scope: TeamScope,
    d: OrchestrationDispatch,
    task: OrchestrationTask,
    state: OrchestrationSnapshot,
  ) {
    const peerId = d.target.peerId!;
    const call = (request: PeerCall) =>
      this.peers.call(scope, peerId, request) as Promise<PeerStatus>;
    const id = d.id;
    const after = this.snapshot(scope).messages.filter(
      (m) =>
        m.dispatchId === id &&
        m.to === "coordinator" &&
        (m.kind === "message" || m.kind === "question"),
    ).length;
    let observation: PeerStatus;
    if (!d.binding) {
      // Replaying a submit sends the same task identity, even when its first receipt was lost.
      observation = await call({
        op: "submit",
        dispatchId: id,
        title: task.title,
        spec: workerInstructions(state, task),
        worktree: d.target.worktree,
        mode: d.target.mode,
        roleId: d.target.roleId!,
      });
    } else observation = await call({ op: "status", dispatchId: id, after });
    if (d.stopRequested)
      observation = await call({ op: "stop", dispatchId: id, after });
    if (!d.binding || d.status === "unknown")
      await this.write(scope, {
        type: "bind",
        dispatchId: id,
        binding: { peerId, ref: remoteRef(id) },
      });
    if (d.peerStatus !== observation.status)
      await this.write(scope, {
        type: "peerStatus",
        dispatchId: id,
        status: observation.status,
      });
    if (!!d.awaitingInput !== !!observation.awaitingInput)
      await this.write(scope, {
        type: "awaitingInput",
        dispatchId: id,
        value: !!observation.awaitingInput,
      });
    for (const m of observation.events) {
      const messageId = stableId(id, m.id);
      const mail = {
        id: messageId,
        dispatchId: id,
        body: m.body,
        requestId: messageId,
      };
      await this.write(
        scope,
        m.kind === "question"
          ? { ...mail, type: "ask" }
          : { ...mail, type: "send", to: "coordinator" },
      );
    }
    if (observation.more) return;
    const outcome =
      observation.status === "completed" ? "succeeded" : observation.status;
    if (
      outcome === "failed" ||
      outcome === "succeeded" ||
      outcome === "cancelled"
    ) {
      await this.write(scope, {
        type: "report",
        dispatchId: id,
        outcome,
        body: observation.body || outcome,
      });
    }
  }
  private async deliver(scope: TeamScope) {
    const snapshot = this.snapshot(scope);
    const unavailable = new Set<string>();
    for (const m of snapshot.messages.filter((m) => !m.deliveredAt)) {
      const d = snapshot.dispatches.find((d) => d.id === m.dispatchId)!;
      const task = snapshot.tasks.find((t) => t.id === d.taskId)!;
      const mailbox = m.to === "coordinator" ? "coordinator" : d.id;
      if (unavailable.has(mailbox)) continue;
      try {
        if (m.to === "coordinator" && task.source) {
          // The paired coordinator reads this durable mailbox from its own machine.
          await this.write(scope, { type: "delivered", messageId: m.id });
          continue;
        }
        if (m.to === "coordinator") {
          await this.execution.deliverCoordinator(
            scope.projectId,
            scope.sessionId,
            m.id,
            `[${task.title} · ${m.kind}] ${m.body}`,
          );
        } else if (active(d) && task.currentDispatchId === d.id) {
          if (d.target.kind === "local")
            await this.execution.deliver(d.id, m.id, m.body);
          else if (m.replyTo) {
            await this.peers.call(scope, d.target.peerId!, {
              op: "answer",
              dispatchId: d.id,
              messageId: m.replyTo,
              body: m.body,
            });
          } else
            await this.peers.call(scope, d.target.peerId!, {
              op: "message",
              dispatchId: d.id,
              messageId: m.id,
              body: m.body,
            });
        }
        await this.write(scope, { type: "delivered", messageId: m.id });
      } catch {
        unavailable.add(mailbox);
      }
    }
  }
  async refreshAll() {
    await Promise.all(
      Array.from(this.activeScopes, async ([key, scope]) => {
        // Mail is committed before delivery. Its stable ID is also the execution host's delivery key.
        await this.deliver(scope).catch(() => {});
        await Promise.allSettled(
          this.snapshot(scope)
            .dispatches.filter(active)
            .map((d) => this.sync(scope, d.id)),
        );
        const state = this.snapshot(scope);
        const capacity = Math.max(
          0,
          4 - state.dispatches.filter(active).length,
        );
        const ready = state.tasks
          .filter((t) => t.status === "ready" && t.deps.length > 0 && !t.source)
          .slice(0, capacity);
        if (
          !ready.length &&
          !state.dispatches.some(active) &&
          !state.messages.some((m) => !m.deliveredAt)
        )
          this.activeScopes.delete(key);
        await Promise.allSettled(
          ready.map((task) =>
            this.mutate(scope, {
              type: "start",
              taskId: task.id,
              requestId: stableId("dependencies", task.id),
            }),
          ),
        );
      }),
    );
  }
}
