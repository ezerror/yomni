import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type {
  AcknowledgeRunCommit,
  PendingRunCommit,
  PrepareRunCommit,
  RunJournalEvent,
  RunQueueClaim,
  RunQueueView,
  RunQueueRead,
  RunQueueChange,
  RunSessionCommit,
  RunSessionData,
  RunSessionSnapshot,
  RunStateChange,
  PersistedToolWait,
  ToolWaitDecision,
  ToolWaitIdentity,
  ToolWaitIntent,
} from "@yomni/contracts/run-state";
import {
  matchesRecordHistory,
  recordHistoryBase,
  type ConversationRecordsClient,
} from "./conversation-records";

export class RunToolWaitClient {
  constructor(private readonly binding: ServiceHandle) {}

  async park(
    intent: ToolWaitIntent,
    scope: ServiceCallScope,
  ): Promise<PersistedToolWait | null> {
    return (await this.binding.call(
      "park",
      intent,
      scope,
    )) as PersistedToolWait | null;
  }

  async decide(
    {
      sessionId,
      runId,
      callId,
      fingerprint,
    }: ToolWaitIdentity & { readonly fingerprint: string },
    decision: ToolWaitDecision,
    scope: ServiceCallScope,
  ): Promise<boolean> {
    return (
      (await this.binding.call(
        "decide",
        { sessionId, runId, callId, fingerprint, decision },
        scope,
      )) === true
    );
  }
}

export interface RunStateClient {
  get(
    sessionId: string,
    scope?: ServiceCallScope,
  ): Promise<RunSessionSnapshot | null>;
  list(scope?: ServiceCallScope): Promise<readonly RunSessionSnapshot[]>;
  pending(scope?: ServiceCallScope): Promise<readonly PendingRunCommit[]>;
  changes(scope?: ServiceCallScope): AsyncIterableIterator<RunStateChange>;
  commit(
    input: RunSessionCommit,
    scope?: ServiceCallScope,
  ): Promise<RunSessionSnapshot>;
  prepare(
    input: PrepareRunCommit,
    scope?: ServiceCallScope,
  ): Promise<PendingRunCommit>;
  acknowledge(
    input: AcknowledgeRunCommit,
    scope?: ServiceCallScope,
  ): Promise<RunSessionSnapshot>;
  updateDraft(
    sessionId: string,
    runId: string,
    draft: Pick<
      NonNullable<RunSessionData["run"]>,
      "content" | "thinking" | "metrics"
    >,
    scope?: ServiceCallScope,
  ): Promise<RunSessionSnapshot>;
  claim(
    sessionId: string,
    messageIds: readonly string[],
    scope?: ServiceCallScope,
  ): Promise<RunQueueClaim>;
  release(
    sessionId: string,
    claimId: string,
    scope?: ServiceCallScope,
  ): Promise<void>;
  erase(sessionId: string, scope?: ServiceCallScope): Promise<void>;
  readonly queue: {
    view(sessionId: string, scope?: ServiceCallScope): Promise<RunQueueView>;
    enqueue(
      sessionId: string,
      message: RunSessionData["pendingInputs"][number],
      scope?: ServiceCallScope,
    ): Promise<void>;
    read(
      sessionId: string,
      options?: {
        claim?: boolean;
        limit?: number;
        mode?: "all" | "steer";
        closeIfEmpty?: boolean;
      },
      scope?: ServiceCallScope,
    ): Promise<RunQueueRead>;
    change(
      sessionId: string,
      messageId: string,
      change: RunQueueChange,
      scope?: ServiceCallScope,
    ): Promise<void>;
    clear(
      sessionId: string,
      expectedIds: readonly string[],
      expectedContents?: readonly string[],
      scope?: ServiceCallScope,
    ): Promise<void>;
    release(
      sessionId: string,
      claimId: string,
      messageId: string,
      scope?: ServiceCallScope,
    ): Promise<void>;
  };
  readonly journal: {
    list(
      sessionId: string,
      scope?: ServiceCallScope,
    ): Promise<readonly RunJournalEvent[]>;
    append(event: RunJournalEvent, scope?: ServiceCallScope): Promise<void>;
    appendBatch(
      events: readonly RunJournalEvent[],
      scope?: ServiceCallScope,
    ): Promise<void>;
  };
}

/** Uses existing standard service bindings; it owns no fallback files or execution loop. */
export function runStateClient(handles: {
  query: ServiceHandle;
  write: ServiceHandle;
  journalQuery: ServiceHandle;
  journalWrite: ServiceHandle;
}): RunStateClient {
  return {
    get: async (sessionId, scope) =>
      (await handles.query.call(
        "get",
        { sessionId },
        scope,
      )) as RunSessionSnapshot | null,
    list: async (scope) =>
      (await handles.query.call(
        "list",
        {},
        scope,
      )) as readonly RunSessionSnapshot[],
    pending: async (scope) =>
      (await handles.query.call(
        "pending",
        {},
        scope,
      )) as readonly PendingRunCommit[],
    changes: (scope) =>
      handles.query.subscribe(
        "changed",
        scope,
      ) as AsyncIterableIterator<RunStateChange>,
    commit: async (input, scope) =>
      (await handles.write.call("commit", input, scope)) as RunSessionSnapshot,
    prepare: async (input, scope) =>
      (await handles.write.call("prepare", input, scope)) as PendingRunCommit,
    acknowledge: async (input, scope) =>
      (await handles.write.call(
        "acknowledge",
        input,
        scope,
      )) as RunSessionSnapshot,
    updateDraft: async (sessionId, runId, draft, scope) =>
      (await handles.write.call(
        "updateDraft",
        { sessionId, runId, draft },
        scope,
      )) as RunSessionSnapshot,
    claim: async (sessionId, messageIds, scope) =>
      (await handles.write.call(
        "claim",
        { sessionId, messageIds },
        scope,
      )) as RunQueueClaim,
    release: async (sessionId, claimId, scope) => {
      await handles.write.call("release", { sessionId, claimId }, scope);
    },
    erase: async (sessionId, scope) => {
      await handles.write.call("erase", { sessionId }, scope);
    },
    queue: {
      release: async (sessionId, claimId, messageId, scope) => {
        await handles.write.call(
          "release",
          { sessionId, claimId, messageId },
          scope,
        );
      },
      view: async (sessionId, scope) =>
        (await handles.query.call(
          "queueView",
          { sessionId },
          scope,
        )) as RunQueueView,
      enqueue: async (sessionId, message, scope) => {
        await handles.write.call("enqueue", { sessionId, message }, scope);
      },
      read: async (sessionId, options = {}, scope) =>
        (await handles.write.call(
          "readQueue",
          { sessionId, options },
          scope,
        )) as RunQueueRead,
      change: async (sessionId, messageId, change, scope) => {
        await handles.write.call(
          "changeQueue",
          { sessionId, messageId, change },
          scope,
        );
      },
      clear: async (sessionId, expectedIds, expectedContents, scope) => {
        await handles.write.call(
          "clearQueue",
          {
            sessionId,
            expectedIds,
            ...(expectedContents ? { expectedContents } : {}),
          },
          scope,
        );
      },
    },
    journal: {
      list: async (sessionId, scope) =>
        (await handles.journalQuery.call(
          "list",
          { sessionId },
          scope,
        )) as readonly RunJournalEvent[],
      append: async (event, scope) => {
        await handles.journalWrite.call("append", { event }, scope);
      },
      appendBatch: async (events, scope) => {
        try {
          await handles.journalWrite.call("appendBatch", { events }, scope);
        } catch (error) {
          // Batch append is an optional v1 extension. METHOD is the registry's
          // pre-dispatch capability result; storage, validation and provider
          // execution errors must never be mistaken for lack of batching.
          if (
            !error ||
            typeof error !== "object" ||
            !("code" in error) ||
            error.code !== "METHOD"
          )
            throw error;
          for (const event of events)
            await handles.journalWrite.call("append", { event }, scope);
        }
      },
    },
  };
}

export class RunCommitError extends Error {
  constructor(
    readonly code: "STALE" | "DELETED" | "UNSAFE" | "CONTENDED" | "HISTORY",
    message: string,
  ) {
    super(message);
    this.name = "RunCommitError";
  }
}

export interface RunCommitCoordinator {
  commit(
    input: RunCommitInput,
    scope?: ServiceCallScope,
  ): Promise<RunSessionSnapshot>;
  settle(
    intent: PendingRunCommit,
    scope?: ServiceCallScope,
  ): Promise<RunSessionSnapshot>;
  /** Replays this caller's durable intents; one failed session does not skip the others. */
  recover(scope?: ServiceCallScope): Promise<readonly RunSessionSnapshot[]>;
}
/** The coordinator captures a durable content base unless the caller already bound one. */
export type RunCommitInput = Omit<PrepareRunCommit, "recordBase"> & {
  readonly recordBase?: PrepareRunCommit["recordBase"];
};

/** Explicitly coordinates separate owners. Rebase changes only the CAS precondition of immutable append effects. */
export function runCommitCoordinator(
  records: ConversationRecordsClient,
  runs: RunStateClient,
  options: { readonly maxRebases?: number } = {},
): RunCommitCoordinator {
  const maxRebases = options.maxRebases ?? 16;
  if (!Number.isSafeInteger(maxRebases) || maxRebases < 0)
    throw new RangeError("maxRebases must be a nonnegative integer");
  const queues = new Map<string, Promise<void>>();
  function serialize<T>(id: string, work: () => Promise<T>): Promise<T> {
    const result = (queues.get(id) ?? Promise.resolve()).then(work);
    const settled = result.then(
      () => {},
      () => {},
    );
    queues.set(id, settled);
    void settled.then(() => {
      if (queues.get(id) === settled) queues.delete(id);
    });
    return result;
  }
  async function current(intent: PendingRunCommit, scope?: ServiceCallScope) {
    scope?.signal?.throwIfAborted();
    const state = await runs.get(intent.sessionId, scope);
    if (
      !state ||
      !intent.next.run ||
      state.data.run?.runId !== intent.next.run.runId
    )
      throw new RunCommitError(
        "STALE",
        "Run output belongs to another or deleted execution",
      );
    const pending = state.pendingCommit;
    if (pending?.operationId === intent.operationId) {
      // Replaying prepare authenticates the owner against persisted intent; supplied payload is never authoritative.
      return {
        state,
        pending: await runs.prepare(
          {
            sessionId: pending.sessionId,
            expectedRevision: state.revision,
            operationId: pending.operationId,
            recordCommit: pending.recordCommit,
            recordBase: pending.recordBase,
            next: pending.next,
          },
          scope,
        ),
      };
    }
    if (state.lastCommit?.operationId === intent.operationId)
      return { state, pending: undefined };
    throw new RunCommitError(
      "STALE",
      "The prepared output is no longer current for this execution",
    );
  }
  async function settle(
    intent: PendingRunCommit,
    scope?: ServiceCallScope,
  ): Promise<RunSessionSnapshot> {
    assertAppend(intent.recordCommit);
    for (let attempt = 0; attempt <= maxRebases; attempt++) {
      scope?.signal?.throwIfAborted();
      const receipt = await records.operation(
        intent.sessionId,
        intent.operationId,
        scope,
      );
      const live = await current(intent, scope);
      const record = await records.get(
        { id: intent.sessionId, includeDeleted: true },
        scope,
      );
      if (!record || record.deletedAt)
        throw new RunCommitError(
          "DELETED",
          "Conversation was deleted; output cannot recreate it",
        );
      if (receipt)
        return runs.acknowledge(
          { sessionId: intent.sessionId, receipt },
          scope,
        );
      if (!live.pending)
        throw new RunCommitError(
          "STALE",
          "The acknowledged output no longer has a record receipt",
        );
      intent = live.pending;
      assertAppend(intent.recordCommit);
      if (!(await matchesRecordHistory(intent.recordBase, record.messages)))
        throw new RunCommitError(
          "HISTORY",
          "Conversation history was edited or removed; prepared output needs review",
        );
      await assertInputHistory(live.state, record.messages);
      if (record.revision < intent.recordCommit.expectedRevision)
        throw new RunCommitError(
          "STALE",
          "Record revision precedes the prepared output boundary",
        );
      const existingIds = new Set(record.messages.map((message) => message.id));
      if (
        intent.recordCommit.appendMessages?.some((message) =>
          existingIds.has(message.id),
        )
      )
        throw new RunCommitError(
          "UNSAFE",
          "A prepared message identity already exists without this operation's receipt",
        );
      try {
        const committed = await records.commit(
          { ...intent.recordCommit, expectedRevision: record.revision },
          scope,
        );
        if (
          !committed.operation ||
          committed.operation.operationId !== intent.operationId
        )
          throw new RunCommitError(
            "UNSAFE",
            "Record provider did not return the prepared operation receipt",
          );
        return await runs.acknowledge(
          { sessionId: intent.sessionId, receipt: committed.operation },
          scope,
        );
      } catch (error) {
        scope?.signal?.throwIfAborted();
        // An uncertain response may follow a durable write. Its receipt wins over a later unrelated edit.
        const saved = await records.operation(
          intent.sessionId,
          intent.operationId,
          scope,
        );
        if (saved) {
          await current(intent, scope);
          const present = await records.get(
            { id: intent.sessionId, includeDeleted: true },
            scope,
          );
          if (!present || present.deletedAt)
            throw new RunCommitError(
              "DELETED",
              "Conversation was deleted; output cannot recreate it",
            );
          return runs.acknowledge(
            { sessionId: intent.sessionId, receipt: saved },
            scope,
          );
        }
        const latest = await records.get(
          { id: intent.sessionId, includeDeleted: true },
          scope,
        );
        if (!latest || latest.deletedAt)
          throw new RunCommitError(
            "DELETED",
            "Conversation was deleted; output cannot recreate it",
          );
        if (latest.revision <= record.revision) throw error;
      }
    }
    throw new RunCommitError(
      "CONTENDED",
      "Conversation keeps changing; retry the durable prepared output",
    );
  }
  return {
    commit: (input, scope) =>
      serialize(input.sessionId, async () => {
        assertAppend(input.recordCommit);
        scope?.signal?.throwIfAborted();
        const previous = await runs.get(input.sessionId, scope);
        if (previous?.pendingCommit?.operationId === input.operationId)
          return settle(previous.pendingCommit, scope);
        if (previous?.lastCommit?.operationId === input.operationId) {
          const synthetic: PendingRunCommit = {
            ...input,
            recordBase: input.recordBase ?? { messageCount: 0, hash: "" },
            owner: "",
            preparedAt: previous.updatedAt,
          };
          return settle(synthetic, scope);
        }
        const record = await records.get(
          { id: input.sessionId, includeDeleted: true },
          scope,
        );
        if (!record || record.deletedAt)
          throw new RunCommitError(
            "DELETED",
            "Conversation was deleted; output cannot recreate it",
          );
        if (!previous)
          throw new RunCommitError("STALE", "Execution state is unavailable");
        await assertInputHistory(previous, record.messages);
        const recordBase =
          input.recordBase ?? (await recordHistoryBase(record.messages));
        if (!(await matchesRecordHistory(recordBase, record.messages)))
          throw new RunCommitError(
            "HISTORY",
            "Conversation history no longer matches the result boundary",
          );
        return settle(
          await runs.prepare({ ...input, recordBase }, scope),
          scope,
        );
      }),
    settle: (intent, scope) =>
      serialize(intent.sessionId, () => settle(intent, scope)),
    recover: async (scope) => {
      const results = await Promise.allSettled(
        (await runs.pending(scope)).map((intent) =>
          serialize(intent.sessionId, () => settle(intent, scope)),
        ),
      );
      const failed = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failed.length)
        throw new AggregateError(
          failed.map((result) => result.reason),
          "Some prepared run outputs require recovery",
        );
      return results.map(
        (result) =>
          (result as PromiseFulfilledResult<RunSessionSnapshot>).value,
      );
    },
  };
}

async function assertInputHistory(
  state: RunSessionSnapshot,
  messages: Parameters<typeof recordHistoryBase>[0],
): Promise<void> {
  const base = state.data.inputHistory;
  const start = state.data.run?.startMessageId;
  if (
    (start &&
      (!base ||
        !messages
          .slice(0, base.messageCount)
          .some((message) => message.id === start))) ||
    (base && !(await matchesRecordHistory(base, messages)))
  )
    throw new RunCommitError(
      "HISTORY",
      "The original run input was edited or removed; output cannot be appended automatically",
    );
}

function assertAppend(value: PrepareRunCommit["recordCommit"]): void {
  if (
    !value ||
    !value.operationId ||
    Object.keys(value).some(
      (key) =>
        ![
          "id",
          "expectedRevision",
          "operationId",
          "appendMessages",
          "events",
        ].includes(key),
    )
  )
    throw new RunCommitError(
      "UNSAFE",
      "Coordinated run output can only append its own messages and producer events",
    );
}

/** Resume a durable append intent, including safe CAS rebases and uncertain record responses. */
export function settleRunCommit(
  intent: PendingRunCommit,
  records: ConversationRecordsClient,
  runs: RunStateClient,
  scope?: ServiceCallScope,
): Promise<RunSessionSnapshot> {
  return runCommitCoordinator(records, runs).settle(intent, scope);
}

export function commitRunResult(
  input: RunCommitInput,
  records: ConversationRecordsClient,
  runs: RunStateClient,
  scope?: ServiceCallScope,
): Promise<RunSessionSnapshot> {
  return runCommitCoordinator(records, runs).commit(input, scope);
}
