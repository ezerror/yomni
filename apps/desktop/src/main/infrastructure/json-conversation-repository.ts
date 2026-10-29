import { readFile, readdir, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  Conversation,
  ConversationSummary,
  SessionId,
  RunId,
  RunLifecycle,
} from "@anypal/contracts";
import type { ConversationRepository } from "../services/conversation-service";
import { readJson, writeJson } from "./atomic-json";
import {
  conversationTombstone,
  conversationAttachmentIds,
} from "../services/conversation-tombstone";

export class JsonConversationRepository implements ConversationRepository {
  private index: Promise<ConversationSummary[]> | undefined;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly generations = new Map<
    SessionId,
    { runId: RunId; revision: string; deleted: boolean }
  >();
  constructor(
    private readonly rootPath: string,
    private readonly purgeDeletedSession?: (id: SessionId) => Promise<void>,
    private readonly attachmentStorage?: {
      validate(ids: readonly string[]): Promise<void>;
      remove(ids: readonly string[]): Promise<void>;
    },
    private readonly historyIndex?: {
      update(value: Conversation): Promise<void>;
      remove(id: string): Promise<void>;
      prune(ids: readonly string[]): Promise<void>;
    },
  ) {}

  async list(): Promise<readonly ConversationSummary[]> {
    const index = await this.readIndex();
    return structuredClone(index).sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    );
  }

  async get(id: SessionId): Promise<Conversation | null> {
    try {
      const conversation = JSON.parse(
        await readFile(this.conversationPath(id), "utf8"),
      ) as Conversation;
      this.remember(conversation);
      if (conversation.run?.checkpointRevision && !conversation.deletedAt) {
        const draft = await readJson<{
          revision: string;
          value: Pick<RunLifecycle, "content" | "thinking" | "metrics">;
        } | null>(this.draftPath(id), null);
        if (draft?.revision === conversation.run.checkpointRevision)
          return {
            ...conversation,
            run: { ...conversation.run, ...draft.value },
          };
      }
      return conversation;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  save(conversation: Conversation): Promise<void> {
    // All conversations share one index, so serialize writes across session IDs.
    const result = this.writeQueue.then(() => this.persist(conversation));
    this.writeQueue = result.catch(() => undefined);
    return result;
  }

  async saveRunDraft(
    id: SessionId,
    runId: RunId,
    value: Pick<RunLifecycle, "content" | "thinking" | "metrics">,
  ): Promise<void> {
    // ConversationService serializes this operation with this session's commits.
    if (!this.generations.has(id)) await this.get(id);
    const generation = this.generations.get(id);
    if (!generation || generation.deleted) return;
    if (generation.runId !== runId)
      throw new Error("Run draft belongs to a different execution");
    await writeJson(this.draftPath(id), {
      revision: generation.revision,
      value,
    });
  }

  private remember(conversation: Conversation): void {
    if (conversation.deletedAt || !conversation.run?.checkpointRevision) {
      this.generations.delete(conversation.id);
      return;
    }
    this.generations.set(conversation.id, {
      runId: conversation.run.runId,
      revision: conversation.run.checkpointRevision,
      deleted: !!conversation.deletedAt,
    });
    if (this.generations.size > 64)
      this.generations.delete(this.generations.keys().next().value!);
  }

  rebuildIndex(): Promise<void> {
    const result = this.writeQueue.then(async () => {
      let files: string[];
      try {
        files = await readdir(join(this.rootPath, "conversations"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        files = [];
      }
      const index: ConversationSummary[] = [];
      for (const file of files) {
        if (!/^[0-9a-f-]{36}\.json$/i.test(file)) continue;
        const id = file.slice(0, -5) as SessionId;
        let conversation = await this.get(id);
        if (conversation) {
          if (conversation.id !== id)
            throw new Error("Conversation file identity mismatch");
          // Complete interrupted deletion before exposing the rebuilt index.
          if (conversation.deletedAt) {
            const tombstone = conversationTombstone(conversation);
            if (JSON.stringify(conversation) !== JSON.stringify(tombstone))
              await writeJson(this.conversationPath(id), tombstone);
            conversation = tombstone;
            await this.purgeDeletedData(conversation);
          } else {
            await this.historyIndex?.update(conversation);
            await this.purgeUnreferencedAttachments(conversation);
          }
          index.push(this.summary(conversation));
        }
      }
      await writeJson(this.indexPath(), index);
      this.index = Promise.resolve(index);
      await this.historyIndex?.prune(
        index.filter((item) => !item.deletedAt).map((item) => item.id),
      );
    });
    this.writeQueue = result.catch(() => undefined);
    return result;
  }

  private async persist(conversation: Conversation): Promise<void> {
    if (conversation.deletedAt)
      conversation = conversationTombstone(conversation);
    else if (this.attachmentStorage) {
      const previous = await this.get(conversation.id);
      const existing = new Set(
        previous ? conversationAttachmentIds(previous) : [],
      );
      await this.attachmentStorage.validate(
        conversationAttachmentIds(conversation).filter(
          (id) => !existing.has(id),
        ),
      );
    }
    if (conversation.run)
      conversation = {
        ...conversation,
        run: { ...conversation.run, checkpointRevision: randomUUID() },
      };
    await writeJson(this.conversationPath(conversation.id), conversation);
    this.remember(conversation);
    const index = (await this.readIndex()).filter(
      (item) => item.id !== conversation.id,
    );
    index.push(this.summary(conversation));
    await writeJson(this.indexPath(), index);
    this.index = Promise.resolve(index);
    if (conversation.deletedAt) await this.purgeDeletedData(conversation);
    else {
      await this.historyIndex?.update(conversation);
      await this.purgeUnreferencedAttachments(conversation);
    }
  }

  private summary(conversation: Conversation): ConversationSummary {
    return {
      ...(conversation.assistant ? { assistant: conversation.assistant } : {}),
      ...(conversation.delegationSource
        ? { delegationSource: conversation.delegationSource }
        : {}),
      projectId: conversation.projectId,
      ...(conversation.workspaceBinding
        ? { workspaceBinding: conversation.workspaceBinding }
        : {}),
      ...(conversation.run
        ? {
            run: {
              version: conversation.run.version,
              runId: conversation.run.runId,
              status: conversation.run.status,
              phase: conversation.run.phase,
              startedAt: conversation.run.startedAt,
              updatedAt: conversation.run.updatedAt,
              ...(conversation.run.error
                ? { error: conversation.run.error }
                : {}),
            },
          }
        : {}),
      ...(conversation.pinned !== undefined
        ? { pinned: conversation.pinned }
        : {}),
      ...(conversation.pinScope ? { pinScope: conversation.pinScope } : {}),
      ...(conversation.archived !== undefined
        ? { archived: conversation.archived }
        : {}),
      ...(conversation.hidden !== undefined
        ? { hidden: conversation.hidden }
        : {}),
      ...(conversation.deletedAt ? { deletedAt: conversation.deletedAt } : {}),
      id: conversation.id,
      title: conversation.title,
      updatedAt: conversation.updatedAt,
    };
  }

  private async purgeDeletedData(conversation: Conversation): Promise<void> {
    await this.historyIndex?.remove(conversation.id);
    await rm(this.draftPath(conversation.id), { force: true });
    await this.purgeDeletedSession?.(conversation.id);
    await this.purgeUnreferencedAttachments(conversation);
  }

  private async purgeUnreferencedAttachments(
    conversation: Conversation,
  ): Promise<void> {
    if (
      !this.attachmentStorage ||
      !conversation.pendingAttachmentCleanup?.length
    )
      return;
    const unreferenced = new Set(conversation.pendingAttachmentCleanup);
    // A failed cleanup may be retried after this same conversation has attached
    // one of the IDs again. Its current references are authoritative too.
    if (!conversation.deletedAt)
      conversationAttachmentIds(conversation).forEach((id) =>
        unreferenced.delete(id),
      );
    // All conversation commits and deletion reconciliation use the same write queue.
    // Read authoritative files, since the shared index may have been interrupted.
    for (const file of await readdir(join(this.rootPath, "conversations"))) {
      if (!/^[0-9a-f-]{36}\.json$/i.test(file)) continue;
      const other = await this.get(file.slice(0, -5) as SessionId);
      if (other && !other.deletedAt)
        conversationAttachmentIds(other).forEach((id) =>
          unreferenced.delete(id),
        );
    }
    await this.attachmentStorage.remove([...unreferenced]);
    await writeJson(this.conversationPath(conversation.id), {
      ...conversation,
      pendingAttachmentCleanup: [],
    });
  }

  private async readIndex(): Promise<ConversationSummary[]> {
    if (!this.index) {
      const pending = readJson<ConversationSummary[]>(
        this.indexPath(),
        [],
      ).catch((error) => {
        if (this.index === pending) this.index = undefined;
        throw error;
      });
      this.index = pending;
    }
    return this.index;
  }

  private indexPath(): string {
    return join(this.rootPath, "index.json");
  }

  private draftPath(id: SessionId): string {
    this.conversationPath(id); // Validate before constructing any storage path.
    return join(this.rootPath, "run-drafts", `${id}.json`);
  }

  private conversationPath(id: SessionId): string {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("无效的对话 ID");
    return join(this.rootPath, "conversations", `${id}.json`);
  }
}
