export interface Project {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly source: "builtin" | "local";
}
export interface ProjectSnapshot {
  readonly activeId: string;
  readonly items: readonly Project[];
}
