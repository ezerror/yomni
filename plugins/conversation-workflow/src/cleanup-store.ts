import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationWorkflowDeleted } from "@yomni/contracts/conversation-workflow";
import type { SessionId } from "@yomni/contracts";
import type {
  ConversationRecordHistoryBase,
  ConversationRecordMessage,
} from "@yomni/contracts/conversation-records";
import { writeJson } from "./atomic-json";

export interface DeletionIntent extends ConversationWorkflowDeleted {
  readonly completed: boolean;
}
export interface HistoryDeletionIntent {
  readonly sessionId: SessionId;
  readonly operationId: string;
  readonly base: ConversationRecordHistoryBase;
  readonly removedIds: readonly string[];
  readonly appended: readonly ConversationRecordMessage[];
  readonly runId?: string;
  readonly restoreQueuedStart?: true;
  readonly recallCancelledInput?: true;
  readonly messageLinkReplacement?:
    | NonNullable<import("@yomni/contracts/conversation-workflow").ConversationWorkflowSnapshot["pendingMessageLinkReplacement"]>
    | null;
  readonly retainedDraftAttachments?: readonly string[];
}
export interface AttachmentCleanupIntent {
  readonly sessionId: string;
  readonly ids: readonly string[];
}
/** Workflow-owned deletion acknowledgements; record content and execution truth never live here. */
export class WorkflowCleanupStore {
  private intents: DeletionIntent[] = [];
  private queued: Promise<void> = Promise.resolve();
  private history: HistoryDeletionIntent[] = [];
  private attachments: AttachmentCleanupIntent[] = [];
  constructor(private readonly root: string) {}
  async initialize(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    try {
      this.intents = JSON.parse(
        await readFile(join(this.root, "deletions.json"), "utf8"),
      ) as DeletionIntent[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      this.history = JSON.parse(
        await readFile(join(this.root, "history-deletions.json"), "utf8"),
      ) as HistoryDeletionIntent[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      this.attachments = JSON.parse(
        await readFile(join(this.root, "attachment-cleanup.json"), "utf8"),
      ) as AttachmentCleanupIntent[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async list(): Promise<readonly DeletionIntent[]> {
    await this.queued;
    return structuredClone(this.intents);
  }
  prepare(value: ConversationWorkflowDeleted): Promise<void> {
    return this.mutate(() => {
      if (!this.intents.some((item) => item.sessionId === value.sessionId))
        this.intents.push({ ...value, completed: false });
    });
  }
  complete(id: SessionId): Promise<void> {
    return this.mutate(() => {
      this.intents = this.intents.map((item) =>
        item.sessionId === id ? { ...item, completed: true } : item,
      );
    });
  }
  acknowledge(id: SessionId, owner: string): Promise<void> {
    return this.mutate(() => {
      this.intents = this.intents.map((item) =>
        item.sessionId === id
          ? { ...item, owners: item.owners.filter((entry) => entry !== owner) }
          : item,
      );
    });
  }
  close(): Promise<void> {
    return this.queued;
  }
  async attachmentCleanups(): Promise<readonly AttachmentCleanupIntent[]> {
    await this.queued;
    return structuredClone(this.attachments);
  }
  stageAttachments(sessionId: string, ids: readonly string[]): Promise<void> {
    if (!ids.length) return Promise.resolve();
    return this.mutateAttachments(() => {
      const existing = this.attachments.find(
        (item) => item.sessionId === sessionId,
      );
      this.attachments = [
        ...this.attachments.filter((item) => item.sessionId !== sessionId),
        { sessionId, ids: [...new Set([...(existing?.ids ?? []), ...ids])] },
      ];
    });
  }
  completeAttachments(
    sessionId: string,
    ids: readonly string[],
  ): Promise<void> {
    if (!ids.length) return Promise.resolve();
    return this.mutateAttachments(() => {
      this.attachments = this.attachments
        .map((item) =>
          item.sessionId === sessionId
            ? { ...item, ids: item.ids.filter((id) => !ids.includes(id)) }
            : item,
        )
        .filter((item) => item.ids.length);
    });
  }
  private mutateAttachments(update: () => void): Promise<void> {
    const result = this.queued.then(async () => {
      const before = structuredClone(this.attachments);
      update();
      try {
        await writeJson(
          join(this.root, "attachment-cleanup.json"),
          this.attachments,
        );
      } catch (error) {
        this.attachments = before;
        throw error;
      }
    });
    this.queued = result.catch(() => {});
    return result;
  }
  async historyDeletions(): Promise<readonly HistoryDeletionIntent[]> {
    await this.queued;
    return structuredClone(this.history);
  }
  prepareHistory(intent: HistoryDeletionIntent): Promise<void> {
    return this.mutateHistory(() => {
      this.history = [
        ...this.history.filter((item) => item.sessionId !== intent.sessionId),
        intent,
      ];
    });
  }
  completeHistory(id: SessionId): Promise<void> {
    return this.mutateHistory(() => {
      this.history = this.history.filter((item) => item.sessionId !== id);
    });
  }
  private mutateHistory(update: () => void): Promise<void> {
    const result = this.queued.then(async () => {
      const before = structuredClone(this.history);
      update();
      try {
        await writeJson(
          join(this.root, "history-deletions.json"),
          this.history,
        );
      } catch (error) {
        this.history = before;
        throw error;
      }
    });
    this.queued = result.catch(() => {});
    return result;
  }
  private mutate(update: () => void): Promise<void> {
    const next = this.queued.then(async () => {
      const before = structuredClone(this.intents);
      update();
      try {
        await writeJson(join(this.root, "deletions.json"), this.intents);
      } catch (error) {
        this.intents = before;
        throw error;
      }
    });
    this.queued = next.catch(() => {});
    return next;
  }
}
