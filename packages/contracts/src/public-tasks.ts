export type TaskStatus =
  "queued" | "running" | "cancelling" | "succeeded" | "failed" | "cancelled";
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
export interface TaskSnapshot {
  id: string;
  owner: string;
  title: string;
  revision: number;
  binding: {
    projectId?: string | undefined;
    sessionId?: string | undefined;
    workspacePath?: string | undefined;
  };
  scope: "view" | "session" | "project";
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
