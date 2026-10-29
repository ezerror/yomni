import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ModelSelection, ScheduledRunTarget } from "@anypal/contracts";
import type {
  WorkflowContextMode,
  WorkflowGraph,
  WorkflowSchedule,
} from "./graph";

export type NodeStatus =
  | "pending"
  | "scheduled"
  | "running"
  | "completed"
  | "skipped"
  | "failed"
  | "cancelled";
export interface NodeState {
  status: NodeStatus;
  sessionId?: string;
  runId?: string;
  target?: ScheduledRunTarget;
  handoff?: string;
  output?: string;
  stderr?: string;
  exitCode?: number | null;
  branchResult?: boolean;
  branchId?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  usage?: { inputTokens: number; outputTokens: number; source: "provider" | "estimate" };
  dueAt?: string;
}
export interface FlowRecord {
  id: string;
  projectId: string;
  workspacePath?: string;
  parentSessionId: string;
  toolCallId?: string;
  taskId?: string;
  graph: WorkflowGraph;
  contextMode: WorkflowContextMode;
  selection: ModelSelection;
  status: "draft" | "running" | "completed" | "failed" | "cancelled";
  nodes: Record<string, NodeState>;
  createdAt: string;
  updatedAt: string;
  error?: string;
}
export interface ScheduledWorkflow {
  id: string;
  projectId: string;
  workspacePath?: string;
  parentSessionId: string;
  title: string;
  graph: WorkflowGraph;
  contextMode: WorkflowContextMode;
  selection: ModelSelection;
  schedule: WorkflowSchedule;
  nextAt: string | null;
  paused: boolean;
  lastFlowId?: string;
  lastRunAt?: string;
  lastError?: string;
  runCount?: number;
  createdAt: string;
  updatedAt: string;
}
type Database = {
  version: 1;
  flows: FlowRecord[];
  tasks: ScheduledWorkflow[];
  modes: Record<string, boolean>;
};
const blank = (): Database => ({ version: 1, flows: [], tasks: [], modes: {} });
const copy = <T>(value: T): T => structuredClone(value);

export class WorkflowStore {
  private data = blank();
  private writeQueue: Promise<unknown> = Promise.resolve();
  private readonly path: string;
  constructor(directory: string) {
    this.path = join(directory, "workflows.json");
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as Database;
      if (
        raw.version !== 1 ||
        !Array.isArray(raw.flows) ||
        !Array.isArray(raw.tasks) ||
        !raw.modes ||
        typeof raw.modes !== "object"
      )
        throw new Error("Invalid workflow database");
      this.data = raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.data = blank();
    }
  }

  flow(id: string): FlowRecord | undefined {
    return copy(this.data.flows.find((item) => item.id === id));
  }
  allFlows(): FlowRecord[] {
    return copy(this.data.flows);
  }
  flows(projectId: string, sessionId?: string): FlowRecord[] {
    return copy(
      this.data.flows.filter(
        (item) =>
          item.projectId === projectId &&
          (!sessionId || item.parentSessionId === sessionId),
      ),
    );
  }
  task(id: string): ScheduledWorkflow | undefined {
    return copy(this.data.tasks.find((item) => item.id === id));
  }
  tasks(projectId?: string): ScheduledWorkflow[] {
    return copy(
      this.data.tasks.filter(
        (item) => !projectId || item.projectId === projectId,
      ),
    );
  }
  mode(projectId: string, sessionId: string): boolean {
    return this.data.modes[JSON.stringify([projectId, sessionId])] === true;
  }
  async modeForRun(projectId: string, sessionId: string): Promise<boolean> {
    if (this.mode(projectId, sessionId)) return true;
    const draftKey = JSON.stringify([projectId, ""]);
    if (!sessionId || !this.data.modes[draftKey]) return false;
    const sessionKey = JSON.stringify([projectId, sessionId]);
    if (sessionKey in this.data.modes) return false;
    await this.mutate((data) => {
      if (data.modes[draftKey] && !(sessionKey in data.modes)) {
        data.modes[sessionKey] = true;
        data.modes[draftKey] = false;
      }
    });
    return this.mode(projectId, sessionId);
  }
  async setMode(
    projectId: string,
    sessionId: string,
    enabled: boolean,
  ): Promise<void> {
    await this.mutate((data) => {
      data.modes[JSON.stringify([projectId, sessionId])] = enabled;
    });
  }
  async saveFlow(flow: FlowRecord): Promise<void> {
    await this.mutate((data) => {
      const index = data.flows.findIndex((item) => item.id === flow.id);
      if (index < 0) data.flows.push(copy(flow));
      else data.flows[index] = copy(flow);
    });
  }
  async saveTask(task: ScheduledWorkflow): Promise<void> {
    await this.mutate((data) => {
      const index = data.tasks.findIndex((item) => item.id === task.id);
      if (index < 0) data.tasks.push(copy(task));
      else data.tasks[index] = copy(task);
    });
  }
  async removeTask(id: string): Promise<void> {
    await this.mutate((data) => {
      data.tasks = data.tasks.filter((item) => item.id !== id);
    });
  }
  private async mutate(change: (data: Database) => void): Promise<void> {
    const write = this.writeQueue
      .catch(() => {})
      .then(async () => {
        change(this.data);
        await mkdir(dirname(this.path), { recursive: true });
        const temporary = `${this.path}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify(this.data));
        await rename(temporary, this.path);
      });
    this.writeQueue = write;
    await write;
  }
}
