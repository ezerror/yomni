import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  appendFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  truncate,
} from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { sliceToolOutputPage, toolOutputPreview } from "@yomni/contracts";
import type {
  ConversationRecordChange,
  ConversationRecordCommit,
  ConversationRecordCommitResult,
  ConversationRecordCreate,
  ConversationRecordEventPage,
  ConversationRecordJson,
  ConversationRecordReceipt,
  ConversationRecordSnapshot,
  ConversationRecordSummary,
} from "@yomni/contracts/conversation-records";

const id = z.string().uuid();
const references = z.array(z.string().min(1));
const json: z.ZodType<ConversationRecordJson> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(json),
    z.record(json),
  ]),
);
const message = z
  .object({
    id: z.string().min(1),
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: z.string(),
    createdAt: z.string().datetime(),
    attachmentRefs: references.optional(),
    metadata: z.record(json).optional(),
  })
  .strict();
const draft = z
  .object({ content: z.string(), attachmentRefs: references })
  .strict();
const preferences = z
  .object({
    modelSelection: z.record(json).optional(),
    executorSelection: z.record(json).optional(),
    goalObjective: z.string().optional(),
    presentation: z.record(json).optional(),
    references: z.record(json).optional(),
  })
  .strict();
const patch = z
  .object({
    title: z.string().optional(),
    projectId: z.string().min(1).nullable().optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    preferences: preferences.optional(),
  })
  .strict();
export const createInput = z
  .object({
    id: id.optional(),
    title: z.string().optional(),
    projectId: z.string().min(1).optional(),
    initial: z
      .object({
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
        preferences: preferences.optional(),
        messages: z.array(message).optional(),
        draft: draft.nullable().optional(),
        attachmentRefs: references.optional(),
        events: z
          .array(z.object({ type: z.string().min(1), payload: json }).strict())
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .transform(exactJson);
export const commitInput = z
  .object({
    id,
    expectedRevision: z.number().int().nonnegative(),
    operationId: z.string().uuid().optional(),
    patch: patch.optional(),
    messages: z.array(message).optional(),
    appendMessages: z.array(message).optional(),
    draft: draft.nullable().optional(),
    attachmentRefs: references.optional(),
    events: z
      .array(z.object({ type: z.string().min(1), payload: json }).strict())
      .optional(),
  })
  .strict()
  .refine(
    (value) => !(value.messages && value.appendMessages),
    "Choose replacement or appended messages",
  )
  .transform(exactJson);
const logged = z
  .object({
    version: z.literal(1),
    cursor: z.number().int().positive(),
    time: z.string().datetime(),
    action: z.union([
      z.object({ kind: z.literal("created"), value: createInput }).strict(),
      z.object({ kind: z.literal("committed"), value: commitInput }).strict(),
    ]),
  })
  .strict();
type Logged = z.infer<typeof logged>;
interface Entry {
  snapshot: ConversationRecordSnapshot;
  references: readonly string[];
  history: ConversationRecordChange[];
  operations: ReadonlyMap<
    string,
    { fingerprint: string; receipt: ConversationRecordReceipt }
  >;
}
const tombstone = z
  .object({
    version: z.literal(1),
    snapshot: z
      .object({
        version: z.literal(1),
        id,
        projectId: z.string().min(1).optional(),
        title: z.literal(""),
        pinned: z.literal(false),
        archived: z.literal(false),
        preferences: z.object({}).strict(),
        createdAt: z.string().datetime(),
        updatedAt: z.string().datetime(),
        deletedAt: z.string().datetime(),
        revision: z.number().int().positive(),
        cursor: z.number().int().positive(),
        messages: z.array(message).max(0),
        draft: z.null(),
        attachmentRefs: references.max(0),
      })
      .strict(),
    change: z
      .object({
        id,
        revision: z.number().int().positive(),
        cursor: z.number().int().positive(),
        time: z.string().datetime(),
        kind: z.literal("deleted"),
        attachmentRefs: references.max(0),
        releasedAttachmentRefs: references,
        events: z.array(z.never()).max(0),
      })
      .strict(),
  })
  .strict()
  .refine(
    (value) =>
      value.snapshot.id === value.change.id &&
      value.snapshot.revision === value.snapshot.cursor &&
      value.snapshot.cursor === value.change.cursor &&
      value.snapshot.revision === value.change.revision &&
      value.snapshot.deletedAt === value.change.time,
    "Conversation deletion marker identity or cursor mismatch",
  )
  .transform(exactJson);

export class ConversationRecordError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "CONFLICT" | "DELETED" | "CLOSED" | "CORRUPT",
    message: string,
  ) {
    super(message);
    this.name = "ConversationRecordError";
  }
}

/** Owns durable records. No run status, execution checkpoint, attachment bytes or search database lives here. */
export class ConversationRecordStore {
  private readonly entries = new Map<string, Entry>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly failures = new Map<string, unknown>();
  private readonly listeners = new Set<
    (event: ConversationRecordChange) => void
  >();
  private initialized = false;
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(private readonly root: string) {}

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.closed)
      throw new ConversationRecordError(
        "CLOSED",
        "Conversation records are closed",
      );
    await mkdir(this.root, { recursive: true });
    this.entries.clear();
    const files = await readdir(this.root);
    // A durable deletion marker wins even when a previous unlink was interrupted.
    for (const file of files.filter((name) => name.endsWith(".deleted.json"))) {
      const sessionId = id.parse(file.slice(0, -13));
      const value = tombstone.parse(
        JSON.parse(await readFile(join(this.root, file), "utf8")),
      );
      if (
        value.version !== 1 ||
        value.snapshot.id !== sessionId ||
        !value.snapshot.deletedAt ||
        value.change.kind !== "deleted"
      )
        throw new ConversationRecordError(
          "CORRUPT",
          "Invalid conversation deletion marker",
        );
      this.entries.set(sessionId, {
        snapshot: value.snapshot,
        references: [],
        history: [value.change],
        operations: new Map(),
      });
      await rm(this.path(sessionId), { force: true });
    }
    const sessions = files
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => id.parse(name.slice(0, -6)))
      .filter((sessionId) => !this.entries.has(sessionId));
    const parallelReads = 8;
    for (let offset = 0; offset < sessions.length; offset += parallelReads) {
      const batch = sessions.slice(offset, offset + parallelReads);
      // Drain independent readers before reporting corruption. In particular,
      // tail repair must never continue after initialization has failed.
      const results = await Promise.allSettled(
        batch.map((sessionId) => this.replayRecord(sessionId)),
      );
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
        if (result.value)
          this.entries.set(result.value.snapshot.id, result.value);
      }
    }
    this.initialized = true;
  }

  private async replayRecord(sessionId: string): Promise<Entry | undefined> {
    const path = this.path(sessionId);
    let entry: Entry | undefined;
    const pending: Buffer[] = [];
    let sealedBytes = 0;
    for await (const chunk of createReadStream(path)) {
      let start = 0;
      for (let end = chunk.indexOf(0x0a); end !== -1; end = chunk.indexOf(0x0a, start)) {
        const part = chunk.subarray(start, end);
        const line = pending.length ? Buffer.concat([...pending, part]) : part;
        if (line.length)
          entry = this.apply(sessionId, entry, logged.parse(JSON.parse(line.toString("utf8"))));
        pending.length = 0;
        sealedBytes += line.length + 1;
        start = end + 1;
      }
      if (start < chunk.length) pending.push(chunk.subarray(start));
    }
    // A newline seals a commit. Repair only the final unsealed append.
    if (!sealedBytes) {
      await rm(path, { force: true });
      return;
    }
    if (pending.length) await truncate(path, sealedBytes);
    if (!entry)
      throw new ConversationRecordError(
        "CORRUPT",
        "Conversation history has no creation record",
      );
    return entry;
  }

  subscribe(listener: (event: ConversationRecordChange) => void): () => void {
    this.assertOpen();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async list(
    query: { projectId?: string | null; includeDeleted?: boolean } = {},
  ): Promise<readonly ConversationRecordSummary[]> {
    this.assertOpen();
    await this.flush();
    return [...this.entries.values()]
      .map(({ snapshot }) => snapshot)
      .filter(
        (value) =>
          (query.includeDeleted || !value.deletedAt) &&
          (query.projectId === undefined ||
            (query.projectId === null
              ? value.projectId === undefined
              : value.projectId === query.projectId)),
      )
      .sort(
        (left, right) =>
          right.updatedAt.localeCompare(left.updatedAt) ||
          left.id.localeCompare(right.id),
      )
      .map(({ messages: _messages, draft: _draft, ...summary }) =>
        structuredClone(summary),
      );
  }

  get(
    sessionId: string,
    includeDeleted = false,
  ): Promise<ConversationRecordSnapshot | null> {
    return this.serialize(id.parse(sessionId), () => {
      const value = this.entries.get(sessionId)?.snapshot;
      return Promise.resolve(
        value && (includeDeleted || !value.deletedAt)
          ? structuredClone(value)
          : null,
      );
    });
  }

  getSummary(sessionId: string, includeDeleted = false) {
    return this.serialize(id.parse(sessionId), async () => {
      const value = this.entries.get(sessionId)?.snapshot;
      if (!value || (!includeDeleted && value.deletedAt)) return null;
      const { messages: _messages, draft: _draft, ...summary } = value;
      return structuredClone(summary);
    });
  }

  getForDisplay(sessionId: string, includeDeleted = false) {
    return this.serialize(id.parse(sessionId), async () => {
      const value = this.entries.get(sessionId)?.snapshot;
      if (!value || (!includeDeleted && value.deletedAt)) return null;
      return structuredClone({
        ...value,
        messages: value.messages.map((message) => message.role === "tool"
          ? { ...message, ...toolOutputPreview(message.content) }
          : message),
      });
    });
  }

  readToolOutput(
    sessionId: string,
    messageId: string,
    offset: number,
    projectId?: string,
  ) {
    return this.serialize(id.parse(sessionId), async () => {
      const value = this.entries.get(sessionId)?.snapshot;
      if (!value || value.deletedAt || (projectId && value.projectId !== projectId))
        return null;
      const message = value.messages.find(({ id, role }) => id === messageId && role === "tool");
      return message ? sliceToolOutputPage(message.content, offset) : null;
    });
  }

  create(
    raw: ConversationRecordCreate,
    signal?: AbortSignal,
  ): Promise<ConversationRecordSnapshot> {
    const value = createInput.parse(raw);
    const sessionId = value.id ?? randomUUID();
    return this.serialize(sessionId, async () => {
      signal?.throwIfAborted();
      if (this.entries.has(sessionId))
        throw new ConversationRecordError(
          "CONFLICT",
          "This conversation identity already exists",
        );
      return this.persist(sessionId, {
        version: 1,
        cursor: 1,
        time: new Date().toISOString(),
        action: { kind: "created", value: { ...value, id: sessionId } },
      });
    });
  }

  commit(
    raw: ConversationRecordCommit,
    signal?: AbortSignal,
  ): Promise<ConversationRecordCommitResult> {
    const value = commitInput.parse(raw);
    return this.serialize(value.id, async () => {
      signal?.throwIfAborted();
      const receipt =
        value.operationId &&
        this.entries.get(value.id)?.operations.get(value.operationId);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint(value))
          throw new ConversationRecordError(
            "CONFLICT",
            "This operation identity belongs to another commit",
          );
        return {
          ...structuredClone(this.entries.get(value.id)!.snapshot),
          operation: receipt.receipt,
        };
      }
      const entry = this.current(value.id, value.expectedRevision);
      const snapshot = await this.persist(value.id, {
        version: 1,
        cursor: entry.snapshot.cursor + 1,
        time: new Date().toISOString(),
        action: { kind: "committed", value },
      });
      return {
        ...snapshot,
        ...(value.operationId
          ? {
              operation: this.entries
                .get(value.id)!
                .operations.get(value.operationId)!.receipt,
            }
          : {}),
      };
    });
  }

  operation(
    sessionId: string,
    operationId: string,
  ): Promise<ConversationRecordReceipt | null> {
    return this.serialize(id.parse(sessionId), async () =>
      structuredClone(
        this.entries.get(sessionId)?.operations.get(id.parse(operationId))
          ?.receipt ?? null,
      ),
    );
  }

  remove(
    sessionId: string,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<ConversationRecordSnapshot> {
    id.parse(sessionId);
    return this.serialize(sessionId, async () => {
      signal?.throwIfAborted();
      const deleted = this.entries.get(sessionId)?.snapshot;
      if (
        deleted?.deletedAt &&
        [deleted.revision, deleted.revision - 1].includes(expectedRevision)
      ) {
        // A previous attempt may have committed its marker before unlink failed.
        await rm(this.path(sessionId), { force: true });
        return structuredClone(deleted);
      }
      const entry = this.current(sessionId, expectedRevision);
      const time = new Date().toISOString();
      const snapshot: ConversationRecordSnapshot = {
        version: 1,
        id: sessionId,
        ...(entry.snapshot.projectId
          ? { projectId: entry.snapshot.projectId }
          : {}),
        title: "",
        pinned: false,
        archived: false,
        preferences: {},
        createdAt: entry.snapshot.createdAt,
        updatedAt: time,
        revision: expectedRevision + 1,
        cursor: entry.snapshot.cursor + 1,
        deletedAt: time,
        messages: [],
        draft: null,
        attachmentRefs: [],
      };
      const change: ConversationRecordChange = {
        id: sessionId,
        revision: snapshot.revision,
        cursor: snapshot.cursor,
        time,
        kind: "deleted",
        attachmentRefs: [],
        releasedAttachmentRefs: entry.snapshot.attachmentRefs,
        events: [],
      };
      await this.atomicJson(join(this.root, `${sessionId}.deleted.json`), {
        version: 1,
        snapshot,
        change,
      });
      this.entries.set(sessionId, {
        snapshot,
        references: [],
        history: [change],
        operations: new Map(),
      });
      this.emit(change);
      await rm(this.path(sessionId), { force: true });
      return structuredClone(snapshot);
    });
  }

  events(
    sessionId: string,
    after = 0,
    limit = 100,
  ): Promise<ConversationRecordEventPage> {
    return this.serialize(id.parse(sessionId), async () => {
      const entry = this.entries.get(sessionId);
      if (!entry)
        throw new ConversationRecordError(
          "NOT_FOUND",
          "Conversation unavailable; refresh the record list",
        );
      if (
        !Number.isSafeInteger(after) ||
        after < 0 ||
        after > entry.snapshot.cursor ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 1000
      )
        throw new ConversationRecordError(
          "CONFLICT",
          "Choose an existing cursor and a page size from 1 to 1000",
        );
      const events = entry.history
        .filter((event) => event.cursor > after)
        .slice(0, limit);
      const nextCursor = events.at(-1)?.cursor ?? after;
      return structuredClone({
        events,
        nextCursor,
        revision: entry.snapshot.revision,
        hasMore: nextCursor < entry.snapshot.cursor,
      });
    });
  }

  async flush(): Promise<void> {
    await Promise.all([...this.queues.values()]);
    if (this.failures.size)
      throw new AggregateError(
        [...this.failures.values()],
        "Conversation storage needs recovery before writing again",
      );
  }

  close(): Promise<void> {
    this.closed = true;
    return (this.closing ??= this.flush().finally(() => {
      this.listeners.clear();
    }));
  }

  private assertOpen(): void {
    if (!this.initialized || this.closed)
      throw new ConversationRecordError(
        "CLOSED",
        "Conversation records are unavailable; activate their provider first",
      );
  }
  private current(sessionId: string, revision: number): Entry {
    const entry = this.entries.get(sessionId);
    if (!entry)
      throw new ConversationRecordError(
        "NOT_FOUND",
        "Conversation unavailable; refresh the record list",
      );
    if (entry.snapshot.deletedAt)
      throw new ConversationRecordError(
        "DELETED",
        "Conversation was deleted; choose another conversation",
      );
    if (entry.snapshot.revision !== revision)
      throw new ConversationRecordError(
        "CONFLICT",
        "Conversation changed; reload it before saving",
      );
    return entry;
  }
  private serialize<T>(
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.assertOpen();
    const result = (this.queues.get(sessionId) ?? Promise.resolve()).then(
      () => {
        if (this.failures.has(sessionId))
          throw new ConversationRecordError(
            "CORRUPT",
            "Conversation storage needs recovery before writing again",
          );
        return operation();
      },
    );
    const settled = result.then(
      () => {},
      () => {},
    );
    this.queues.set(sessionId, settled);
    void settled.then(() => {
      if (this.queues.get(sessionId) === settled) this.queues.delete(sessionId);
    });
    return result;
  }
  private path(sessionId: string): string {
    return join(this.root, `${id.parse(sessionId)}.jsonl`);
  }

  private async persist(
    sessionId: string,
    event: Logged,
  ): Promise<ConversationRecordSnapshot> {
    const next = this.apply(sessionId, this.entries.get(sessionId), event);
    const line = `${JSON.stringify(event)}\n`;
    // An open failure has not appended anything. Keep the previous revision
    // readable so the coordinator can verify its receipt and retry the same
    // operation. Once writing starts, a failed append, sync or close is
    // ambiguous and still requires replay before accepting any more changes.
    const handle = await open(this.path(sessionId), "a");
    try {
      try {
        await appendFile(handle, line, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      this.failures.set(sessionId, error);
      throw error;
    }
    this.entries.set(sessionId, next);
    this.emit(next.history.at(-1)!);
    return structuredClone(next.snapshot);
  }

  private apply(
    sessionId: string,
    previous: Entry | undefined,
    event: Logged,
  ): Entry {
    if (
      event.cursor !== (previous?.snapshot.cursor ?? 0) + 1 ||
      event.action.value.id !== sessionId
    )
      throw new ConversationRecordError(
        "CORRUPT",
        "Conversation log identity or cursor mismatch",
      );
    let snapshot: ConversationRecordSnapshot;
    let extraRefs: readonly string[] = previous?.references ?? [];
    const action = event.action;
    if (action.kind === "created") {
      if (previous)
        throw new ConversationRecordError(
          "CORRUPT",
          "Conversation identity was created twice",
        );
      snapshot = {
        version: 1,
        id: sessionId,
        ...(action.value.projectId
          ? { projectId: action.value.projectId }
          : {}),
        title: action.value.title ?? "",
        pinned: action.value.initial?.pinned ?? false,
        archived: action.value.initial?.archived ?? false,
        preferences: action.value.initial?.preferences ?? {},
        createdAt: event.time,
        updatedAt: event.time,
        revision: event.cursor,
        cursor: event.cursor,
        messages: action.value.initial?.messages ?? [],
        draft: action.value.initial?.draft ?? null,
        attachmentRefs: [],
      };
      extraRefs = action.value.initial?.attachmentRefs ?? [];
    } else {
      if (
        !previous ||
        action.value.expectedRevision !== previous.snapshot.revision
      )
        throw new ConversationRecordError(
          "CORRUPT",
          "Conversation revision does not match its log",
        );
      const { projectId, ...metadata } = action.value.patch ?? {};
      const { projectId: previousProject, ...retained } = previous.snapshot;
      const association = projectId === undefined ? previousProject : projectId;
      snapshot = {
        ...retained,
        ...(association ? { projectId: association } : {}),
        ...metadata,
        revision: event.cursor,
        cursor: event.cursor,
        updatedAt: event.time,
        messages: action.value.messages ?? [
          ...previous.snapshot.messages,
          ...(action.value.appendMessages ?? []),
        ],
        draft:
          action.value.draft === undefined
            ? previous.snapshot.draft
            : action.value.draft,
      };
      extraRefs = action.value.attachmentRefs ?? extraRefs;
    }
    if (
      new Set(snapshot.messages.map((message) => message.id)).size !==
      snapshot.messages.length
    )
      throw new ConversationRecordError(
        "CONFLICT",
        "Message identities must be unique within a conversation",
      );
    const refs = [
      ...new Set([
        ...extraRefs,
        ...snapshot.messages.flatMap((message) => message.attachmentRefs ?? []),
        ...(snapshot.draft?.attachmentRefs ?? []),
      ]),
    ];
    snapshot = { ...snapshot, attachmentRefs: refs };
    const change: ConversationRecordChange = {
      id: sessionId,
      cursor: event.cursor,
      revision: event.cursor,
      time: event.time,
      kind: action.kind,
      attachmentRefs: refs,
      releasedAttachmentRefs:
        previous?.snapshot.attachmentRefs.filter(
          (ref) => !refs.includes(ref),
        ) ?? [],
      events:
        action.kind === "committed"
          ? (action.value.events ?? [])
          : (action.value.initial?.events ?? []),
      ...(action.kind === "committed" && action.value.operationId
        ? { operationId: action.value.operationId }
        : {}),
    };
    const operations = new Map(previous?.operations);
    if (action.kind === "committed" && action.value.operationId) {
      if (operations.has(action.value.operationId))
        throw new ConversationRecordError(
          "CORRUPT",
          "Conversation operation was committed twice",
        );
      operations.set(action.value.operationId, {
        fingerprint: fingerprint(action.value),
        receipt: {
          operationId: action.value.operationId,
          revision: event.cursor,
          cursor: event.cursor,
        },
      });
    }
    return {
      snapshot,
      references: extraRefs,
      history: [...(previous?.history ?? []), change],
      operations,
    };
  }

  private emit(change: ConversationRecordChange): void {
    for (const listener of this.listeners) {
      try {
        listener(structuredClone(change));
      } catch (error) {
        console.warn("Conversation record observer failed", error);
      }
    }
  }
  private async atomicJson(path: string, value: unknown): Promise<void> {
    const temporary = `${path}.${randomUUID()}.pending`;
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(`${JSON.stringify(value)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

function fingerprint(value: ConversationRecordCommit): string {
  const { expectedRevision: _precondition, ...effects } = value;
  return createHash("sha256").update(JSON.stringify(effects)).digest("hex");
}

type ExactJson<T> = T extends ConversationRecordJson
  ? T
  : T extends readonly (infer Item)[]
    ? ExactJson<Item>[]
    : T extends object
      ? {
          [Key in keyof T as undefined extends T[Key] ? never : Key]: ExactJson<
            T[Key]
          >;
        } & {
          [Key in keyof T as undefined extends T[Key]
            ? Key
            : never]?: ExactJson<Exclude<T[Key], undefined>>;
        }
      : T;
/** JSON persistence omits absent optional fields before exposing a snapshot. */
function exactJson<T>(value: T): ExactJson<T> {
  return JSON.parse(JSON.stringify(value)) as ExactJson<T>;
}
