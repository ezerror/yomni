import { randomUUID } from "node:crypto";
import type {
  OrchestrationAction,
  OrchestrationBinding,
  OrchestrationDispatch,
  OrchestrationMessage,
  OrchestrationSnapshot,
  OrchestrationTarget,
  OrchestrationTask,
} from "../shared/orchestration.ts";

export function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`Enter a valid ${label}.`);
  return value;
}

function existing<T extends { id: string }>(
  rows: T[],
  id: string,
  label: string,
): T {
  const row = rows.find((item) => item.id === id);
  if (!row)
    throw new Error(
      `This ${label} no longer exists. Refresh the orchestration.`,
    );
  return row;
}

function newId(rows: { id: string }[], supplied: string | undefined): string {
  const id =
    supplied === undefined ? randomUUID() : requiredText(supplied, "ID");
  if (rows.some((row) => row.id === id))
    throw new Error("This ID is already in use.");
  return id;
}

function target(value?: OrchestrationTarget): OrchestrationTarget {
  if (value === undefined)
    return { kind: "local", mode: "chat", worktree: "current" };
  if (
    !value ||
    !["local", "peer"].includes(value.kind) ||
    !["chat", "terminal"].includes(value.mode) ||
    !["current", "new"].includes(value.worktree)
  )
    throw new Error("Choose an execution target.");
  if (value.kind === "local" && value.peerId !== undefined)
    throw new Error("Choose a remote target for this peer.");
  return {
    kind: value.kind,
    mode: value.mode,
    worktree: value.worktree,
    ...(value.kind === "peer" && {
      peerId: requiredText(value.peerId, "peer"),
    }),
    ...(value.roleId !== undefined && {
      roleId: requiredText(value.roleId, "worker role"),
    }),
  };
}

function refreshReadiness(state: OrchestrationSnapshot) {
  const tasks = new Map(state.tasks.map((task) => [task.id, task]));
  const gated = new Set(
    state.gates
      .filter((gate) => gate.status === "open")
      .map((gate) => gate.taskId),
  );
  // Dependencies must already exist at creation. Insertion order is a topological order.
  for (const task of state.tasks) {
    if (task.currentDispatchId || task.status === "cancelled") continue;
    const dependencies = task.deps.map((id) => tasks.get(id)!);
    if (
      gated.has(task.id) ||
      dependencies.some((dep) =>
        ["blocked", "failed", "cancelled"].includes(dep.status),
      )
    ) {
      task.status = "blocked";
    } else {
      task.status = dependencies.every((dep) => dep.status === "completed")
        ? "ready"
        : "pending";
    }
  }
}

function currentAttempt(state: OrchestrationSnapshot, id: string) {
  const dispatch = existing(state.dispatches, id, "dispatch");
  const task = existing(state.tasks, dispatch.taskId, "task");
  if (task.currentDispatchId !== id)
    throw new Error(
      "This dispatch has been replaced. Open the current attempt.",
    );
  return { task, dispatch };
}

function requireActive(dispatch: OrchestrationDispatch) {
  if (!["starting", "running", "unknown"].includes(dispatch.status)) {
    throw new Error("This dispatch has already finished.");
  }
}

function applyBinding(
  dispatch: OrchestrationDispatch,
  incoming: OrchestrationBinding,
) {
  const binding = { ...dispatch.binding };
  if (!incoming || typeof incoming !== "object")
    throw new Error("Choose a worker to bind.");
  for (const key of [
    "projectId",
    "sessionId",
    "terminalId",
    "ref",
    "peerId",
    "worktreeId",
    "runId",
  ] as const) {
    if (incoming[key] === undefined) continue;
    const value = requiredText(incoming[key], key);
    // A question or follow-up can start a new model turn in the same worker conversation.
    if (key !== "runId" && binding[key] !== undefined && binding[key] !== value)
      throw new Error("This dispatch already has another worker binding.");
    binding[key] = value;
  }
  if (!(binding.sessionId || binding.terminalId || binding.ref))
    throw new Error("Choose a worker to bind.");
  if (binding.peerId !== undefined && binding.peerId !== dispatch.target.peerId)
    throw new Error("The worker belongs to another peer.");
  dispatch.binding = binding;
}

function addMessage(
  state: OrchestrationSnapshot,
  dispatch: OrchestrationDispatch,
  kind: OrchestrationMessage["kind"],
  to: OrchestrationMessage["to"],
  body: string,
  now: number,
  id?: string,
) {
  const message: OrchestrationMessage = {
    id: newId(state.messages, id),
    runId: dispatch.runId,
    taskId: dispatch.taskId,
    dispatchId: dispatch.id,
    kind,
    to,
    body: requiredText(body, "message"),
    createdAt: now,
  };
  state.messages.push(message);
  return message;
}

function start(
  state: OrchestrationSnapshot,
  action: Extract<OrchestrationAction, { type: "start" | "retry" }>,
  now: number,
) {
  const task = existing(state.tasks, action.taskId, "task");
  if (
    state.dispatches.filter((dispatch) =>
      ["starting", "running", "unknown"].includes(dispatch.status),
    ).length >= 4
  )
    throw new Error("Four workers are active. Wait for a worker to finish.");
  const dependenciesReady = task.deps.every(
    (id) => existing(state.tasks, id, "dependency").status === "completed",
  );
  const gated = state.gates.some(
    (gate) => gate.taskId === task.id && gate.status === "open",
  );
  const retryable =
    (task.status === "failed" || task.status === "cancelled") &&
    dependenciesReady &&
    !gated;
  if (action.type === "retry" ? !retryable : task.status !== "ready")
    throw new Error("This task is not ready to start.");
  const previous = task.currentDispatchId
    ? existing(state.dispatches, task.currentDispatchId, "dispatch")
    : undefined;
  const dispatch: OrchestrationDispatch = {
    id: newId(state.dispatches, action.id),
    runId: task.runId,
    taskId: task.id,
    status: "starting",
    attempt: (previous?.attempt ?? 0) + 1,
    target: { ...task.target },
    createdAt: now,
    updatedAt: now,
    ...(action.requestId && { requestId: action.requestId }),
  };
  state.dispatches.push(dispatch);
  task.currentDispatchId = dispatch.id;
  task.status = "dispatched";
  refreshReadiness(state);
}

export function applyOrchestrationAction(
  state: OrchestrationSnapshot,
  action: OrchestrationAction,
  now: number,
): void {
  switch (action.type) {
    case "createRun": {
      state.runs.push({
        id: newId(state.runs, action.id),
        title: requiredText(action.title, "run name"),
        createdAt: now,
      });
      return;
    }
    case "createTask": {
      existing(state.runs, action.runId, "run");
      const id = newId(state.tasks, action.id);
      const deps = action.deps === undefined ? [] : action.deps;
      if (
        !Array.isArray(deps) ||
        new Set(deps).size !== deps.length ||
        deps.some(
          (dep) =>
            dep === id ||
            !state.tasks.some(
              (row) => row.id === dep && row.runId === action.runId,
            ),
        )
      ) {
        throw new Error("Choose distinct dependencies from this run.");
      }
      const task: OrchestrationTask = {
        id,
        runId: action.runId,
        title: requiredText(action.title, "task name"),
        spec: requiredText(action.spec, "task instructions"),
        target: target(action.target),
        deps: [...deps],
        status: "pending",
        createdAt: now,
      };
      if (action.source !== undefined) {
        task.source = {
          grantId: requiredText(action.source?.grantId, "source grant"),
          dispatchId: requiredText(
            action.source?.dispatchId,
            "source dispatch",
          ),
        };
      }
      state.tasks.push(task);
      refreshReadiness(state);
      return;
    }
    case "start":
    case "retry":
      return start(state, action, now);
    case "cancelTask": {
      const task = existing(state.tasks, action.taskId, "task");
      if (task.currentDispatchId)
        throw new Error("Stop this task's worker to cancel it.");
      if (action.body !== undefined)
        task.body = requiredText(action.body, "cancellation reason");
      task.status = "cancelled";
      refreshReadiness(state);
      return;
    }
    case "bind": {
      const { dispatch } = currentAttempt(state, action.dispatchId);
      requireActive(dispatch);
      const previous = JSON.stringify(dispatch.binding);
      applyBinding(dispatch, action.binding);
      // Creating the child conversation or terminal is independent of starting its model turn.
      // Re-observing the same preparation cannot resolve a previous unknown launch.
      const nextStatus =
        dispatch.target.kind === "peer" || dispatch.binding?.runId
          ? "running"
          : dispatch.status;
      if (
        nextStatus === dispatch.status &&
        JSON.stringify(dispatch.binding) === previous
      )
        return;
      dispatch.status = nextStatus;
      dispatch.updatedAt = now;
      return;
    }
    case "report": {
      const { task, dispatch } = currentAttempt(state, action.dispatchId);
      if (dispatch.status === action.outcome && dispatch.body === action.body)
        return;
      requireActive(dispatch);
      if (!["succeeded", "failed", "cancelled"].includes(action.outcome))
        throw new Error("Choose a worker outcome.");
      addMessage(state, dispatch, "report", "coordinator", action.body, now);
      dispatch.status = action.outcome;
      delete dispatch.awaitingInput;
      dispatch.body = action.body;
      dispatch.updatedAt = now;
      task.status =
        action.outcome === "succeeded" ? "completed" : action.outcome;
      refreshReadiness(state);
      return;
    }
    case "requestStop": {
      const { dispatch } = currentAttempt(state, action.dispatchId);
      if (dispatch.stopRequested) return;
      requireActive(dispatch);
      dispatch.stopRequested = true;
      dispatch.updatedAt = now;
      return;
    }
    case "awaitingInput": {
      const { dispatch } = currentAttempt(state, action.dispatchId);
      if (typeof action.value !== "boolean")
        throw new Error("Choose a worker input state.");
      if (Boolean(dispatch.awaitingInput) === action.value) return;
      requireActive(dispatch);
      if (action.value) dispatch.awaitingInput = true;
      else delete dispatch.awaitingInput;
      dispatch.updatedAt = now;
      return;
    }
    case "peerStatus": {
      const { dispatch } = currentAttempt(state, action.dispatchId);
      if (dispatch.target.kind !== "peer")
        throw new Error("Choose a dispatch assigned to a peer.");
      if (
        ![
          "pending",
          "ready",
          "dispatched",
          "completed",
          "failed",
          "blocked",
          "cancelled",
        ].includes(action.status)
      )
        throw new Error("Choose a remote task status.");
      if (dispatch.peerStatus === action.status) return;
      requireActive(dispatch);
      dispatch.peerStatus = action.status;
      dispatch.updatedAt = now;
      return;
    }
    case "unknown": {
      const { dispatch } = currentAttempt(state, action.dispatchId);
      requireActive(dispatch);
      if (dispatch.status === "unknown" && dispatch.body === action.body)
        return;
      addMessage(state, dispatch, "unknown", "coordinator", action.body, now);
      dispatch.status = "unknown";
      dispatch.body = action.body;
      dispatch.updatedAt = now;
      return;
    }
    case "ask":
    case "send": {
      const { dispatch } = currentAttempt(state, action.dispatchId);
      requireActive(dispatch);
      const kind = action.type === "ask" ? "question" : "message";
      const to =
        action.type === "ask" ? "coordinator" : (action.to ?? "worker");
      if (!["coordinator", "worker"].includes(to))
        throw new Error("Choose a message recipient.");
      addMessage(state, dispatch, kind, to, action.body, now, action.id);
      return;
    }
    case "answer": {
      const question = existing(state.messages, action.messageId, "question");
      const { dispatch } = currentAttempt(state, question.dispatchId);
      requireActive(dispatch);
      if (question.kind !== "question" || question.answeredBy)
        throw new Error("Choose an unanswered worker question.");
      const answer = addMessage(
        state,
        dispatch,
        "answer",
        "worker",
        action.body,
        now,
        action.id,
      );
      answer.replyTo = question.id;
      question.answeredBy = answer.id;
      question.readAt ??= now;
      return;
    }
    case "openGate": {
      const task = existing(state.tasks, action.taskId, "task");
      if (task.currentDispatchId || task.status === "cancelled")
        throw new Error("Open a decision before dispatching the task.");
      state.gates.push({
        id: newId(state.gates, action.id),
        runId: task.runId,
        taskId: task.id,
        question: requiredText(action.question, "decision question"),
        status: "open",
        createdAt: now,
      });
      refreshReadiness(state);
      return;
    }
    case "resolveGate": {
      const gate = existing(state.gates, action.gateId, "decision");
      if (gate.status !== "open")
        throw new Error("This decision has already been resolved.");
      gate.resolution = requiredText(action.resolution, "decision");
      gate.status = "resolved";
      gate.resolvedAt = now;
      refreshReadiness(state);
      return;
    }
    case "ack":
      existing(state.messages, action.messageId, "message").readAt ??= now;
      return;
    case "delivered":
      existing(state.messages, action.messageId, "message").deliveredAt ??= now;
      return;
    default:
      throw new Error("Choose an orchestration action.");
  }
}
