export type TaskStatus =
  | "queued"
  | "running"
  | "cancelling"
  | "succeeded"
  | "failed"
  | "cancelled";
export interface TaskProgress {
  completed: number;
  total?: number;
  unit?: string;
  message?: string;
}
export interface TaskContext {
  readonly signal: AbortSignal;
  update(progress: TaskProgress): void;
}
/** Backend callbacks remain local to their owning plugin; frontend tasks submit commands. */
export interface PluginTaskContext extends TaskContext {
  readonly invocation: import("./plugins").ToolContext;
}
export interface PluginTaskStart<T = unknown> {
  readonly title: string;
  readonly context?: import("./plugins").ToolContext;
  readonly scope?: Exclude<TaskSnapshot["scope"], "view">;
  /** Explicit resource ownership, independent of the launching request. */
  readonly signal?: AbortSignal;
  run(context: PluginTaskContext): Promise<T>;
}
export interface PluginTasksApi {
  start<T = unknown>(input: PluginTaskStart<T>): TaskHandle<T>;
}
export interface TaskSnapshot {
  id: string;
  owner: string;
  title: string;
  /** Optional presentation hints; task execution does not perform delivery. */
  presentation?: {
    ownerLabel?: string;
    locale?: string;
    notify?: TaskSubmit["notify"];
  };
  revision: number;
  binding: {
    projectId?: string | undefined;
    sessionId?: string | undefined;
    workspacePath?: string | undefined;
    /** Assigned by the host only for a session task started in an admitted run. */
    runId?: string;
  };
  scope: "view" | "session" | "project" | "plugin";
  status: TaskStatus;
  cancellable?: boolean;
  startedAt?: number;
  endedAt?: number;
  progress?: TaskProgress;
  error?: { code: string; message: string };
  resultAvailable: boolean;
}
export interface TaskSubmit {
  title: string;
  command: string;
  input: unknown;
  scope?: TaskSnapshot["scope"];
  key?: string;
  notify?: "never" | "on-failure" | "on-complete";
}
export interface TaskHandle<T = unknown> {
  readonly id: string;
  snapshot(): Promise<TaskSnapshot>;
  subscribe(
    listener: (snapshot: TaskSnapshot) => void,
    onError?: (error: unknown) => void,
  ): () => void;
  cancel(): Promise<TaskSnapshot>;
  result(): Promise<T>;
}
export interface PublicTasksApi {
  submit<T = unknown>(input: TaskSubmit): Promise<TaskHandle<T>>;
  list(filter?: { status?: TaskStatus[] }): Promise<TaskSnapshot[]>;
  get<T = unknown>(id: string): Promise<TaskHandle<T>>;
}
