import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ModelSelection } from "@yomni/contracts";
import type { RunExecutionTarget as ScheduledRunTarget } from "@yomni/contracts/run-execution";
import type { WorkflowGraph } from "./graph";
import type { WorkflowEvent } from "./event-inbox";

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
  usage?: {
    inputTokens: number;
    outputTokens: number;
    source: "provider" | "estimate";
  };
  dueAt?: string;
}
export interface FlowRecord {
  id: string;
  eventInput?: WorkflowEvent;
  projectId?: string;
  workspacePath?: string;
  workspaceResource?: string;
  parentSessionId: string;
  toolCallId?: string;
  taskId?: string;
  graph: WorkflowGraph;
  selection: ModelSelection;
  status: "draft" | "running" | "completed" | "failed" | "cancelled";
  nodes: Record<string, NodeState>;
  createdAt: string;
  updatedAt: string;
  error?: string;
}
export interface WorkflowDefinition {
  id: string;
  projectId?: string;
  workspacePath?: string;
  workspaceResource?: string;
  title: string;
  graph: WorkflowGraph;
  selection: ModelSelection;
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
  workflows: WorkflowDefinition[];
  modes: Record<string, boolean>;
};
const blank = (): Database => ({
  version: 1,
  flows: [],
  workflows: [],
  modes: {},
});
const copy = <T>(value: T): T => structuredClone(value);

export class WorkflowStore {
  private data = blank();
  private writeQueue: Promise<unknown> = Promise.resolve();
  private readonly path: string;
  constructor(directory: string) {
    this.path = join(directory, "workflow-workbench.json");
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as Database;
      if (
        raw.version !== 1 ||
        !Array.isArray(raw.flows) ||
        !Array.isArray(raw.workflows) ||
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
  flows(projectId: string | undefined, sessionId?: string): FlowRecord[] {
    return copy(
      this.data.flows.filter(
        (item) =>
          item.projectId === projectId &&
          (!sessionId || item.parentSessionId === sessionId),
      ),
    );
  }
  workflow(id: string): WorkflowDefinition | undefined {
    return copy(this.data.workflows.find((item) => item.id === id));
  }
  workflows(projectId?: string): WorkflowDefinition[] {
    return copy(
      this.data.workflows.filter(
        (item) => !projectId || item.projectId === projectId,
      ),
    );
  }
  workflowTitles(projectId: string): ReadonlyMap<string, string> {
    return new Map(
      this.data.workflows
        .filter((workflow) => workflow.projectId === projectId)
        .map(({ id, title }) => [id, title]),
    );
  }
  mode(projectId: string | undefined, sessionId: string): boolean {
    return this.data.modes[JSON.stringify([projectId, sessionId])] === true;
  }
  async modeForRun(
    projectId: string | undefined,
    sessionId: string,
  ): Promise<boolean> {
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
    projectId: string | undefined,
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
  async saveWorkflow(workflow: WorkflowDefinition): Promise<void> {
    await this.mutate((data) => {
      const index = data.workflows.findIndex((item) => item.id === workflow.id);
      if (index < 0) data.workflows.push(copy(workflow));
      else data.workflows[index] = copy(workflow);
    });
  }
  async removeWorkflow(id: string): Promise<void> {
    await this.mutate((data) => {
      data.workflows = data.workflows.filter((item) => item.id !== id);
    });
  }
  private async mutate(change: (data: Database) => void): Promise<void> {
    const write = this.writeQueue
      .catch(() => {})
      .then(async () => {
        const next = copy(this.data);
        change(next);
        await mkdir(dirname(this.path), { recursive: true });
        const temporary = `${this.path}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify(next));
        await rename(temporary, this.path);
        this.data = next;
      });
    this.writeQueue = write;
    await write;
  }
}
