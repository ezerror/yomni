import type { ConversationRecordsClient } from "@yomni/plugin-sdk/conversation-records";
import type { RunStateClient } from "@yomni/plugin-sdk/run-state";
import type { ChatMessage } from "@yomni/contracts";
import type { WorkflowAttachments } from "./attachments";
import type { WorkflowCleanupStore } from "./cleanup-store";

export function messageAttachmentIds(
  messages: readonly ChatMessage[],
): string[] {
  return [
    ...new Set(
      messages.flatMap(
        (message) => message.attachments?.map((item) => item.id) ?? [],
      ),
    ),
  ];
}

/** Serializes validation/reservation with collection, without serializing unrelated record writes. */
export class WorkflowAttachmentLifetime {
  private queued: Promise<void> = Promise.resolve();
  private retained = new Map<string, number>();
  constructor(
    private readonly records: ConversationRecordsClient,
    private readonly runs: RunStateClient,
    private readonly cleanup: WorkflowCleanupStore,
    private readonly content?: WorkflowAttachments,
  ) {}

  async change<T>(
    sessionId: string,
    before: readonly string[],
    after: readonly string[],
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = new Set(before),
      next = [...new Set(after)];
    const held = [...new Set([...before, ...after])];
    await this.exclusive(async () => {
      const added = next.filter((id) => !previous.has(id));
      if (added.length) {
        if (!this.content)
          throw new Error(
            "Enable an attachment content provider before saving files",
          );
        await this.content.validate(added);
      }
      for (const id of held)
        this.retained.set(id, (this.retained.get(id) ?? 0) + 1);
    });
    let succeeded = false;
    try {
      await this.cleanup.stageAttachments(
        sessionId,
        before.filter((id) => !next.includes(id)),
      );
      const result = await work();
      succeeded = true;
      return result;
    } finally {
      for (const id of held) {
        const count = (this.retained.get(id) ?? 1) - 1;
        if (count) this.retained.set(id, count);
        else this.retained.delete(id);
      }
      if (succeeded) await this.collect();
    }
  }

  collect(): Promise<void> {
    return this.exclusive(async () => {
      const pending = await this.cleanup.attachmentCleanups();
      if (!pending.length) return;
      const records = await this.records.list({ includeDeleted: true });
      const deleted = new Set(
        records.filter((record) => record.deletedAt).map((record) => record.id),
      );
      const references = new Set(
        records
          .filter((record) => !record.deletedAt)
          .flatMap((record) => record.attachmentRefs),
      );
      for (const state of await this.runs.list()) {
        if (deleted.has(state.sessionId)) continue;
        const tool = state.data.toolExecution;
        for (const id of messageAttachmentIds([
          ...state.data.pendingInputs,
          ...(state.data.queuedStart ? [state.data.queuedStart.message] : []),
          ...(tool ? [tool.assistant, ...tool.results] : []),
        ]))
          references.add(id);
        for (const message of state.pendingCommit?.recordCommit
          .appendMessages ?? []) {
          for (const id of message.attachmentRefs ?? []) references.add(id);
        }
      }
      for (const item of pending) {
        const unused = item.ids.filter(
          (id) => !references.has(id) && !this.retained.has(id),
        );
        if (unused.length) {
          if (!this.content)
            throw new Error(
              "Enable an attachment content provider to finish removing unused files",
            );
          await this.content.remove(unused);
        }
        // An active writer may not yet have committed its reservation. Keep those candidates durable.
        const settled = item.ids.filter((id) => !this.retained.has(id));
        await this.cleanup.completeAttachments(item.sessionId, settled);
      }
    });
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queued.then(work);
    this.queued = result.then(
      () => {},
      () => {},
    );
    return result;
  }
}
