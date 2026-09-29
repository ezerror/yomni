import type { Conversation, SessionId } from "@modera/contracts";

/** Uncommitted new conversations live only in memory until their first message. */
export class SessionDraftStore {
  private readonly drafts = new Map<SessionId, Conversation>();

  constructor(private readonly capacity = 100) {}

  get(id: SessionId): Conversation | undefined {
    return this.drafts.get(id);
  }

  add(draft: Conversation): void {
    this.drafts.set(draft.id, draft);
    while (this.drafts.size > this.capacity)
      this.drafts.delete(this.drafts.keys().next().value!);
  }

  remove(id: SessionId): void {
    this.drafts.delete(id);
  }

  discardProject(projectId: string): void {
    for (const [id, draft] of this.drafts)
      if (draft.projectId === projectId) this.drafts.delete(id);
  }
}
