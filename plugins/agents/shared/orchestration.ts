export type OrchestrationTaskStatus =
  | "pending"
  | "ready"
  | "dispatched"
  | "completed"
  | "failed"
  | "blocked"
  | "cancelled";
export type OrchestrationOutcome = "succeeded" | "failed" | "cancelled";
export type OrchestrationDispatchStatus =
  | "starting"
  | "running"
  | "unknown"
  | OrchestrationOutcome;

export interface OrchestrationTarget {
  kind: "local" | "peer";
  peerId?: string;
  worktree: "current" | "new";
  mode: "chat" | "terminal";
  roleId?: string;
}

export interface OrchestrationBinding {
  projectId?: string;
  sessionId?: string;
  terminalId?: string;
  ref?: string;
  peerId?: string;
  worktreeId?: string;
  runId?: string;
}

export interface OrchestrationRun {
  id: string;
  title: string;
  createdAt: number;
}

export interface OrchestrationTask {
  id: string;
  runId: string;
  title: string;
  spec: string;
  deps: string[];
  target: OrchestrationTarget;
  status: OrchestrationTaskStatus;
  currentDispatchId?: string;
  source?: { grantId: string; dispatchId: string };
  body?: string;
  createdAt: number;
}

export interface OrchestrationDispatch {
  id: string;
  runId: string;
  taskId: string;
  attempt: number;
  target: OrchestrationTarget;
  status: OrchestrationDispatchStatus;
  stopRequested?: boolean;
  awaitingInput?: boolean;
  peerStatus?: OrchestrationTaskStatus;
  binding?: OrchestrationBinding;
  body?: string;
  requestId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrationMessage {
  id: string;
  runId: string;
  taskId: string;
  dispatchId: string;
  kind: "message" | "question" | "answer" | "report" | "unknown";
  to: "coordinator" | "worker";
  body: string;
  replyTo?: string;
  answeredBy?: string;
  readAt?: number;
  deliveredAt?: number;
  createdAt: number;
}

export interface OrchestrationGate {
  id: string;
  runId: string;
  taskId: string;
  question: string;
  status: "open" | "resolved";
  resolution?: string;
  createdAt: number;
  resolvedAt?: number;
}

export interface OrchestrationSnapshot {
  projectId: string;
  sessionId: string;
  revision: number;
  runs: OrchestrationRun[];
  tasks: OrchestrationTask[];
  dispatches: OrchestrationDispatch[];
  messages: OrchestrationMessage[];
  gates: OrchestrationGate[];
}

export type OrchestrationAction = { requestId?: string } & (
  | { type: "createRun"; id?: string; title: string }
  | {
      type: "createTask";
      id?: string;
      runId: string;
      title: string;
      spec: string;
      deps?: string[];
      target?: OrchestrationTarget;
      source?: OrchestrationTask["source"];
    }
  | { type: "cancelTask"; taskId: string; body?: string }
  | { type: "start" | "retry"; taskId: string; id?: string }
  | { type: "bind"; dispatchId: string; binding: OrchestrationBinding }
  | { type: "unknown"; dispatchId: string; body: string }
  | { type: "requestStop"; dispatchId: string }
  | { type: "awaitingInput"; dispatchId: string; value: boolean }
  | { type: "peerStatus"; dispatchId: string; status: OrchestrationTaskStatus }
  | {
      type: "report";
      dispatchId: string;
      outcome: OrchestrationOutcome;
      body: string;
    }
  | {
      type: "send";
      id?: string;
      dispatchId: string;
      body: string;
      to?: "worker" | "coordinator";
    }
  | { type: "ask"; id?: string; dispatchId: string; body: string }
  | { type: "answer"; id?: string; messageId: string; body: string }
  | { type: "openGate"; id?: string; taskId: string; question: string }
  | { type: "resolveGate"; gateId: string; resolution: string }
  | { type: "ack" | "delivered"; messageId: string }
);
