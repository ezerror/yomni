export const worktreeProgressStatuses = [
  "todo",
  "in-progress",
  "in-review",
  "completed",
] as const;

export const worktreeNoteLimit = 500;

export interface WorktreeProgress {
  status: (typeof worktreeProgressStatuses)[number];
  note: string;
}
