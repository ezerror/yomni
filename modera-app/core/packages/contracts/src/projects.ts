export interface Project {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly source: "builtin" | "local" | "ssh";
}
export interface ProjectSnapshot {
  readonly activeId: string;
  readonly items: readonly Project[];
}

export interface ConversationWorkspace {
  readonly projectId: string;
  readonly sessionId?: string;
  readonly path?: string;
  readonly source: "project" | "session" | "task";
}
