import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rm, truncate } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { RunId } from "@yomni/contracts";
import { matchesToolWait } from "@yomni/contracts/run-state";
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
import { writeJson } from "./atomic-json";

const id = z.string().uuid();
const runId = id.transform((value) => value as RunId);
const json: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(json),
    z.record(json),
  ]),
);
const object = z.record(json);
const usage = z
  .object({
    inputTokens: z.number().finite(),
    outputTokens: z.number().finite(),
    cacheReadTokens: z.number().finite().optional(),
    cacheWriteTokens: z.number().finite().optional(),
    reasoningTokens: z.number().finite().optional(),
  })
  .strict();
const metrics = z
  .object({
    model: z.string(),
    durationMs: z.number().finite(),
    thinkingDurationMs: z.number().finite(),
    thinkingTokens: z.number().finite(),
    thinkingTokensEstimated: z.boolean(),
    usage,
    usageSource: z.enum(["provider", "estimate"]),
    firstTextAt: z.string().datetime().optional(),
    context: z
      .object({
        inputTokens: z.number().finite(),
        inputBudget: z.number().finite(),
        outputTokens: z.number().finite().optional(),
        usage: usage.optional(),
        breakdown: z
          .object({
            estimatedTokens: z.number().finite(),
            parts: z.array(
              z
                .object({
                  category: z.enum([
                    "system",
                    "project",
                    "tools",
                    "agents",
                    "user",
                    "assistant",
                    "tool-results",
                    "injected",
                    "mcp",
                    "skills",
                    "other",
                  ]),
                  tokens: z.number().finite(),
                })
                .strict(),
            ),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const historyBase = z
  .object({
    messageCount: z.number().int().nonnegative(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const message = z
  .object({
    id: z.string().min(1),
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: z.string(),
    createdAt: z.string().datetime(),
  })
  .catchall(json);
const selection = z
  .object({
    profileId: z.string().min(1),
    model: z.string().min(1),
    reasoningEffort: z.enum([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
      "default",
    ]),
    harness: z.string().min(1).max(200).optional(),
    fastMode: z.boolean().optional(),
    cliReasoning: z.string().optional(),
  })
  .strict();
const run = z
  .object({
    version: z.literal(1),
    runId,
    status: z.enum([
      "starting",
      "running",
      "pause-requested",
      "paused",
      "completed",
      "cancelled",
      "failed",
      "interrupted",
    ]),
    phase: z.enum(["model", "tool"]),
    agentName: z.string().min(1).optional(),
    startedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    launchApproval: z.object({
      profileId: z.string().min(1),
      mode: z.enum(["ask", "smart", "full"]),
    }).strict().optional(),
    recoverableInvocation: z
      .object({
        selection,
        projectId: z.string().min(1).optional(),
        workspacePath: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .catchall(json);
export const toolWaitIdentity = z.object({
  sessionId: id,
  runId: id,
  callId: z.string().min(1),
});
export const toolWaitDecision = z.union([
  z.object({ type: z.literal("answer"), answer: object, attachments: z.array(z.object({ id, name: z.string().min(1), mimeType: z.string().min(1), size: z.number().int().nonnegative() })).optional() }).strict(),
  z.object({ type: z.enum(["allow", "deny", "cancel"]) }).strict(),
]);
const toolWaitProof = toolWaitIdentity.extend({
  kind: z.enum(["question", "approval"]),
  tool: z.string().min(1),
  toolOwner: z.string().min(1),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  workspacePath: z.string().min(1).optional(),
});
export const toolWaitIntent = toolWaitProof.strict();
export const dataSchema = z
  .object({
    run: run.optional(),
    inputHistory: historyBase.optional(),
    inputClosed: z.boolean().optional(),
    toolExecution: z
      .object({
        version: z.literal(1),
        runId,
        assistant: message,
        dispatched: z.array(z.string()),
        results: z.array(message),
      })
      .strict()
      .optional(),
    toolWait: toolWaitProof
      .extend({
        source: z.string().min(1),
        projectId: z.string().min(1).optional(),
        decision: toolWaitDecision.optional(),
      })
      .strict()
      .optional(),
    pendingInputs: z.array(message),
    queuedStart: z
      .object({
        runId,
        message,
        precedingIds: z.array(z.string().min(1)),
      })
      .strict()
      .optional(),
    pendingObservations: z.array(
      z
        .object({
          runId,
          startMessageId: z.string(),
          endMessageId: z.string(),
          selection: z
            .object({
              profileId: z.string(),
              model: z.string(),
              reasoningEffort: z.enum([
                "none",
                "minimal",
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
                "ultra",
                "default",
              ]),
              harness: z.string().min(1).max(200).optional(),
              fastMode: z.boolean().optional(),
              cliReasoning: z.string().optional(),
            })
            .strict(),
        })
        .strict(),
    ),
    contextCheckpoint: z
      .object({
        version: z.literal(1),
        throughMessageId: z.string(),
        summary: z.string(),
        createdAt: z.string().datetime(),
        retainedUserMessageIds: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
    goal: z
      .object({
        objective: z.string(),
        status: z.enum(["active", "paused", "complete", "budget-limited"]),
        iterations: z.number().int().nonnegative(),
        cycleIterations: z.number().int().nonnegative().optional(),
        lastRunId: runId.optional(),
        startMessageId: z.string().optional(),
        endMessageId: z.string().optional(),
        startedAt: z.string().datetime().optional(),
        completedAt: z.string().datetime().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const recordMessage = z
  .object({
    id: z.string().min(1),
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: z.string(),
    createdAt: z.string().datetime(),
    attachmentRefs: z.array(z.string().min(1)).optional(),
    metadata: object.optional(),
  })
  .strict();
const recordCommit = z
  .object({
    id,
    expectedRevision: z.number().int().nonnegative(),
    operationId: id,
    appendMessages: z.array(recordMessage).optional(),
    events: z
      .array(z.object({ type: z.string().min(1), payload: json }).strict())
      .optional(),
  })
  .strict();
export const prepareSchema = z
  .object({
    sessionId: id,
    expectedRevision: z.number().int().nonnegative(),
    operationId: id,
    recordCommit,
    recordBase: historyBase,
    next: dataSchema,
  })
  .strict();
const receipt = z
  .object({
    operationId: id,
    revision: z.number().int().positive(),
    cursor: z.number().int().positive(),
  })
  .strict();
export const acknowledgeSchema = z.object({ sessionId: id, receipt }).strict();
export const commitSchema = z
  .object({
    sessionId: id,
    expectedRevision: z.number().int().nonnegative(),
    data: dataSchema,
  })
  .strict();
const pendingSchema = z
  .object({
    operationId: id,
    owner: z.string().min(1),
    sessionId: id,
    recordCommit,
    recordBase: historyBase,
    next: dataSchema,
    preparedAt: z.string().datetime(),
  })
  .strict();
const snapshotSchema = z
  .object({
    version: z.literal(1),
    sessionId: id,
    revision: z.number().int().positive(),
    updatedAt: z.string().datetime(),
    recordRevision: z.number().int().positive().optional(),
    data: dataSchema,
    pendingCommit: pendingSchema.optional(),
    lastCommit: receipt.optional(),
  })
  .strict();
export const eventSchema = z
  .object({
    version: z.literal(1),
    seq: z.number().int().positive(),
    time: z.string().datetime(),
    sessionId: id,
    runId,
    source: z.enum(["kernel", "model", "tool", "plugin", "host"]),
    type: z.string().min(1),
    payload: json,
    previousHash: z.string().nullable(),
    hash: z.string(),
  })
  .strict();

export class RunStateError extends Error {
  constructor(
    readonly code: "CONFLICT" | "DELETED" | "UNAVAILABLE" | "NOT_FOUND",
    message: string,
  ) {
    super(message);
    this.name = "RunStateError";
  }
}

/** Durable execution state and hash-chained native journal; it does not drive an Agent loop. */
export class RunStateStore {
  private readonly states = new Map<string, RunSessionSnapshot>();
  private readonly deleted = new Set<string>();
  private readonly journals = new Map<string, readonly RunJournalEvent[]>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly listeners = new Set<(change: RunStateChange) => void>();
  private readonly claims = new Map<
    string,
    Map<string, { owner: string; claimId: string }>
  >();
  private readonly failures = new Map<string, unknown>();
  private readonly journalFailures = new Map<string, unknown>();
  private initialized = false;
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(private readonly root: string) {}

  async initialize(): Promise<void> {
    if (this.closed)
      throw new RunStateError("UNAVAILABLE", "Execution state is closed");
    if (this.initialized) return;
    await mkdir(this.root, { recursive: true });
    const files = await readdir(this.root);
    for (const name of files.filter((file) => file.endsWith(".deleted.json"))) {
      const sessionId = id.parse(name.slice(0, -13));
      const marker = z
        .object({ version: z.literal(1), sessionId: id })
        .strict()
        .parse(JSON.parse(await readFile(join(this.root, name), "utf8")));
      if (marker.sessionId !== sessionId)
        throw new RunStateError(
          "UNAVAILABLE",
          "Run deletion marker identity mismatch",
        );
      this.deleted.add(sessionId);
      await this.eraseFiles(sessionId);
    }
    for (const name of files.filter((file) => file.endsWith(".state.json"))) {
      const sessionId = id.parse(name.slice(0, -11));
      if (this.deleted.has(sessionId)) continue;
      const value = snapshotSchema.parse(
        JSON.parse(await readFile(join(this.root, name), "utf8")),
      ) as RunSessionSnapshot;
      if (value.sessionId !== sessionId)
        throw new RunStateError("UNAVAILABLE", "Run state identity mismatch");
      this.states.set(sessionId, value);
    }
    this.initialized = true;
  }

  subscribe(listener: (change: RunStateChange) => void): () => void {
    this.assertOpen();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  async list(): Promise<readonly RunSessionSnapshot[]> {
    this.assertOpen();
    await this.flushState();
    return structuredClone([...this.states.values()]);
  }
  get(sessionId: string): Promise<RunSessionSnapshot | null> {
    return this.serialize(sessionId, async () =>
      structuredClone(this.states.get(sessionId) ?? null),
    );
  }
  async pending(owner: string): Promise<readonly PendingRunCommit[]> {
    return (await this.list()).flatMap((state) =>
      state.pendingCommit?.owner === owner ? [state.pendingCommit] : [],
    );
  }

  parkToolWait(
    intent: ToolWaitIntent,
    source: string,
    projectId: string | undefined,
    signal?: AbortSignal,
  ): Promise<PersistedToolWait | null> {
    return this.serialize(
      intent.sessionId,
      async () => {
        const current = this.states.get(intent.sessionId);
        if (
          !current ||
          current.pendingCommit ||
          (intent.kind === "question" && intent.toolOwner !== source) ||
          current.data.run?.recoverableInvocation?.projectId !== projectId ||
          !matchesToolWait(current.data, intent)
        )
          return null;
        const wait = current.data.toolWait;
        if (wait) {
          if (
            wait.decision ||
            wait.source !== source ||
            wait.projectId !== projectId ||
            wait.toolOwner !== intent.toolOwner ||
            wait.kind !== intent.kind ||
            wait.fingerprint !== intent.fingerprint ||
            wait.callId !== intent.callId
          )
            throw new RunStateError(
              "CONFLICT",
              "The saved tool wait no longer matches",
            );
          return structuredClone(wait);
        }
        const toolWait: PersistedToolWait = {
          ...intent,
          source,
          ...(projectId === undefined ? {} : { projectId }),
        };
        await this.save(
          {
            ...current,
            revision: current.revision + 1,
            updatedAt: new Date().toISOString(),
            data: { ...current.data, toolWait },
          },
          "state",
        );
        return structuredClone(toolWait);
      },
      signal,
    );
  }

  decideToolWait(
    identity: ToolWaitIdentity & { readonly fingerprint: string },
    source: string,
    projectId: string | undefined,
    decision: ToolWaitDecision,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return this.serialize(
      identity.sessionId,
      async () => {
        const current = this.states.get(identity.sessionId);
        const wait = current?.data.toolWait;
        if (
          !current ||
          current.pendingCommit ||
          !wait ||
          wait.decision ||
          wait.source !== source ||
          wait.projectId !== projectId ||
          wait.runId !== identity.runId ||
          wait.callId !== identity.callId ||
          wait.fingerprint !== identity.fingerprint ||
          (decision.type !== "cancel" &&
            (wait.kind === "question") !== (decision.type === "answer")) ||
          !matchesToolWait(current.data, wait)
        )
          return false;
        await this.save(
          {
            ...current,
            revision: current.revision + 1,
            updatedAt: new Date().toISOString(),
            data: { ...current.data, toolWait: { ...wait, decision } },
          },
          "state",
        );
        return true;
      },
      signal,
    );
  }

  commit(
    raw: RunSessionCommit,
    signal?: AbortSignal,
  ): Promise<RunSessionSnapshot> {
    const value = commitSchema.parse(jsonCopy(raw)) as RunSessionCommit;
    return this.serialize(
      value.sessionId,
      async () => {
        const previous = this.current(value.sessionId, value.expectedRevision);
        if (previous?.pendingCommit)
          throw new RunStateError(
            "CONFLICT",
            "Settle the prepared record commit before changing execution state",
          );
        if (
          previous?.data.run?.runId === value.data.run?.runId &&
          previous?.data.run &&
          value.data.run
        ) {
          if (
            terminal(previous.data.run.status) &&
            !terminal(value.data.run.status)
          )
            throw new RunStateError(
              "CONFLICT",
              "A finished execution cannot be reopened by a late update",
            );
          if (
            previous.data.inputHistory &&
            JSON.stringify(previous.data.inputHistory) !==
              JSON.stringify(value.data.inputHistory)
          )
            throw new RunStateError(
              "CONFLICT",
              "The original run input boundary cannot change within an execution",
            );
        }
        return this.save(
          {
            version: 1,
            sessionId: value.sessionId,
            revision: value.expectedRevision + 1,
            updatedAt: new Date().toISOString(),
            ...(previous?.recordRevision
              ? { recordRevision: previous.recordRevision }
              : {}),
            ...(previous?.lastCommit
              ? { lastCommit: previous.lastCommit }
              : {}),
            data: retainToolWait(
              {
                ...value.data,
                ...(previous?.data.run?.runId === value.data.run?.runId &&
                previous?.data.inputClosed
                  ? { inputClosed: true }
                  : {}),
              },
              previous?.data.toolWait,
            ),
          },
          "state",
        );
      },
      signal,
    );
  }

  updateDraft(
    sessionId: string,
    runId: string,
    draft: unknown,
    signal?: AbortSignal,
  ): Promise<RunSessionSnapshot> {
    const value = z
      .object({
        content: z.string().optional(),
        thinking: z.string().optional(),
        metrics: metrics.optional(),
      })
      .strict()
      .parse(jsonCopy(draft));
    return this.serialize(
      sessionId,
      async () => {
        const previous = this.states.get(sessionId);
        if (
          !previous?.data.run ||
          previous.data.run.runId !== runId ||
          ["completed", "cancelled", "failed", "interrupted"].includes(
            previous.data.run.status,
          ) ||
          previous.pendingCommit
        )
          throw new RunStateError(
            "CONFLICT",
            "Run draft belongs to another or settling execution",
          );
        return this.save(
          {
            ...previous,
            revision: previous.revision + 1,
            updatedAt: new Date().toISOString(),
            data: { ...previous.data, run: { ...previous.data.run, ...value } },
          } as RunSessionSnapshot,
          "state",
        );
      },
      signal,
    );
  }

  prepare(
    raw: PrepareRunCommit,
    owner: string,
    signal?: AbortSignal,
  ): Promise<PendingRunCommit> {
    const value = prepareSchema.parse(jsonCopy(raw)) as PrepareRunCommit;
    if (
      value.recordCommit.id !== value.sessionId ||
      value.recordCommit.operationId !== value.operationId
    )
      throw new RunStateError(
        "CONFLICT",
        "Record commit identity does not match its execution intent",
      );
    return this.serialize(
      value.sessionId,
      async () => {
        const existing = this.states.get(value.sessionId)?.pendingCommit;
        if (existing?.operationId === value.operationId) {
          if (
            existing.owner !== owner ||
            JSON.stringify(existing.recordCommit) !==
              JSON.stringify(value.recordCommit) ||
            JSON.stringify(existing.next) !== JSON.stringify(value.next) ||
            JSON.stringify(existing.recordBase) !==
              JSON.stringify(value.recordBase)
          )
            throw new RunStateError(
              "CONFLICT",
              "This operation identity belongs to another prepared commit",
            );
          return structuredClone(existing);
        }
        const previous = this.current(value.sessionId, value.expectedRevision);
        if (previous?.pendingCommit)
          throw new RunStateError(
            "CONFLICT",
            "Recover the previous prepared commit before preparing another result",
          );
        if (
          !previous?.data.run ||
          previous.data.run.runId !== value.next.run?.runId ||
          terminal(previous.data.run.status)
        )
          throw new RunStateError(
            "CONFLICT",
            "Run output belongs to another or finished execution",
          );
        const pendingCommit: PendingRunCommit = {
          operationId: value.operationId,
          owner,
          sessionId: value.sessionId,
          recordCommit: value.recordCommit,
          recordBase: value.recordBase,
          next: value.next,
          preparedAt: new Date().toISOString(),
        };
        await this.save(
          {
            version: 1,
            sessionId: value.sessionId,
            revision: value.expectedRevision + 1,
            updatedAt: pendingCommit.preparedAt,
            ...(previous?.recordRevision
              ? { recordRevision: previous.recordRevision }
              : {}),
            ...(previous?.lastCommit
              ? { lastCommit: previous.lastCommit }
              : {}),
            data: previous?.data ?? {
              pendingInputs: [],
              pendingObservations: [],
            },
            pendingCommit,
          },
          "prepared",
        );
        return structuredClone(pendingCommit);
      },
      signal,
    );
  }

  acknowledge(
    raw: AcknowledgeRunCommit,
    owner: string,
    signal?: AbortSignal,
  ): Promise<RunSessionSnapshot> {
    const value = acknowledgeSchema.parse(raw);
    return this.serialize(
      value.sessionId,
      async () => {
        const previous = this.states.get(value.sessionId);
        if (!previous)
          throw new RunStateError(
            "NOT_FOUND",
            "Execution state is unavailable",
          );
        if (previous.lastCommit?.operationId === value.receipt.operationId) {
          if (
            JSON.stringify(previous.lastCommit) !==
            JSON.stringify(value.receipt)
          )
            throw new RunStateError(
              "CONFLICT",
              "Commit acknowledgement does not match its existing receipt",
            );
          return structuredClone(previous);
        }
        const intent = previous.pendingCommit;
        if (
          !intent ||
          intent.owner !== owner ||
          intent.operationId !== value.receipt.operationId ||
          intent.next.run?.runId !== previous.data.run?.runId
        )
          throw new RunStateError(
            "CONFLICT",
            "No matching prepared commit belongs to this caller",
          );
        return this.save(
          {
            version: 1,
            sessionId: value.sessionId,
            revision: previous.revision + 1,
            updatedAt: new Date().toISOString(),
            recordRevision: value.receipt.revision,
            data: retainToolWait(intent.next, previous.data.toolWait),
            lastCommit: value.receipt,
          },
          "acknowledged",
        );
      },
      signal,
    );
  }

  claim(
    sessionId: string,
    messageIds: readonly string[],
    owner: string,
    signal?: AbortSignal,
  ): Promise<RunQueueClaim> {
    return this.serialize(
      sessionId,
      async () => {
        const state = this.states.get(sessionId);
        if (!state)
          throw new RunStateError(
            "NOT_FOUND",
            "Execution input queue is unavailable",
          );
        if (state.pendingCommit)
          throw new RunStateError(
            "CONFLICT",
            "Execution input is being committed",
          );
        if (new Set(messageIds).size !== messageIds.length)
          throw new RunStateError(
            "CONFLICT",
            "Choose each queued input only once",
          );
        const held = this.claims.get(sessionId) ?? new Map();
        const messages = messageIds.map((messageId) => {
          const message = state.data.pendingInputs.find(
            (input) => input.id === messageId,
          );
          if (!message || held.has(messageId))
            throw new RunStateError(
              "CONFLICT",
              "Queued input changed or is already being processed",
            );
          return message;
        });
        const claimId = randomUUID();
        for (const messageId of messageIds)
          held.set(messageId, { owner, claimId });
        this.claims.set(sessionId, held);
        return structuredClone({ claimId, messages });
      },
      signal,
    );
  }

  queueView(sessionId: string): Promise<RunQueueView> {
    return this.serialize(sessionId, async () => {
      const state = this.states.get(sessionId);
      return structuredClone({
        inputs: state?.data.pendingInputs ?? [],
        claimedIds: [...(this.claims.get(sessionId)?.keys() ?? [])],
        closed: state?.data.inputClosed ?? false,
      });
    });
  }
  enqueue(
    sessionId: string,
    raw: RunSessionData["pendingInputs"][number],
    signal?: AbortSignal,
  ): Promise<void> {
    const input = message.parse(jsonCopy(raw));
    return this.serialize(
      sessionId,
      async () => {
        const previous = this.states.get(sessionId);
        if (
          !previous?.data.run ||
          terminal(previous.data.run.status) ||
          previous.data.inputClosed ||
          previous.pendingCommit
        )
          throw new RunStateError(
            "CONFLICT",
            "This execution no longer accepts queued input",
          );
        if (
          previous.data.pendingInputs.length >= 16 ||
          previous.data.pendingInputs.some((item) => item.id === input.id)
        )
          throw new RunStateError(
            "CONFLICT",
            "Queued input is full or already contains this message",
          );
        await this.save(
          {
            ...previous,
            revision: previous.revision + 1,
            updatedAt: new Date().toISOString(),
            data: {
              ...previous.data,
              pendingInputs: [...previous.data.pendingInputs, input],
            },
          },
          "state",
        );
      },
      signal,
    );
  }
  readQueue(
    sessionId: string,
    owner: string,
    options: {
      claim?: boolean;
      limit?: number;
      mode?: "all" | "steer";
      closeIfEmpty?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<RunQueueRead> {
    return this.serialize(
      sessionId,
      async () => {
        const previous = this.states.get(sessionId);
        if (!previous)
          throw new RunStateError(
            "NOT_FOUND",
            "Execution input queue is unavailable",
          );
        if (previous.pendingCommit)
          throw new RunStateError(
            "CONFLICT",
            "Execution input is being committed",
          );
        const inputs = previous.data.pendingInputs
          .filter(
            (input) =>
              options.mode !== "steer" ||
              (input.queueTiming === "steer" && !input.queueFailure?.retryOnly),
          )
          .slice(0, options.limit);
        let claimId: string | undefined;
        if (options.claim !== false && inputs.length) {
          const held = this.claims.get(sessionId) ?? new Map();
          if (inputs.some((input) => held.has(input.id)))
            throw new RunStateError(
              "CONFLICT",
              "Queued input is already being processed",
            );
          claimId = randomUUID();
          for (const input of inputs) held.set(input.id, { owner, claimId });
          this.claims.set(sessionId, held);
        }
        if (
          !previous.data.pendingInputs.length &&
          options.closeIfEmpty !== false &&
          !previous.data.inputClosed &&
          !previous.pendingCommit
        )
          await this.save(
            {
              ...previous,
              revision: previous.revision + 1,
              updatedAt: new Date().toISOString(),
              data: { ...previous.data, inputClosed: true },
            },
            "state",
          );
        return structuredClone({
          messages: inputs,
          ...(claimId ? { claimId } : {}),
          closed: this.states.get(sessionId)!.data.inputClosed ?? false,
        });
      },
      signal,
    );
  }
  changeQueue(
    sessionId: string,
    messageId: string,
    change: RunQueueChange,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.serialize(
      sessionId,
      async () => {
        const previous = this.states.get(sessionId);
        if (!previous || previous.pendingCommit)
          throw new RunStateError(
            "CONFLICT",
            "Execution input queue is unavailable or settling",
          );
        const inputs = [...previous.data.pendingInputs];
        const index = inputs.findIndex((input) => input.id === messageId);
        if (index < 0 || this.claims.get(sessionId)?.has(messageId))
          throw new RunStateError(
            "CONFLICT",
            "Queued input changed or is being processed",
          );
        if (change.remove) inputs.splice(index, 1);
        else if (change.move) {
          const target = index + (change.move === "up" ? -1 : 1);
          if (target < 0 || target >= inputs.length) return;
          if (this.claims.get(sessionId)?.has(inputs[target]!.id))
            throw new RunStateError(
              "CONFLICT",
              "Queued input is being processed",
            );
          [inputs[index], inputs[target]] = [inputs[target]!, inputs[index]!];
        } else if (change.steer)
          inputs[index] = { ...inputs[index]!, queueTiming: "steer" };
        else if (change.content !== undefined) {
          if (
            change.content.length > 100000 ||
            (!change.content.trim() && !inputs[index]!.attachments?.length)
          )
            throw new RunStateError(
              "CONFLICT",
              "Queued content must contain text or an attachment",
            );
          inputs[index] = { ...inputs[index]!, content: change.content };
        }
        await this.save(
          {
            ...previous,
            revision: previous.revision + 1,
            updatedAt: new Date().toISOString(),
            data: { ...previous.data, pendingInputs: inputs },
          },
          "state",
        );
      },
      signal,
    );
  }
  clearQueue(
    sessionId: string,
    expectedIds: readonly string[],
    expectedContents?: readonly string[],
    signal?: AbortSignal,
  ): Promise<void> {
    return this.serialize(
      sessionId,
      async () => {
        const previous = this.states.get(sessionId);
        if (
          !previous ||
          previous.pendingCommit ||
          (previous.data.run && !terminal(previous.data.run.status)) ||
          this.claims.get(sessionId)?.size
        )
          throw new RunStateError(
            "CONFLICT",
            "Stop processing queued input before clearing it",
          );
        const inputs = previous.data.pendingInputs;
        if (
          inputs.length !== expectedIds.length ||
          (expectedContents && expectedContents.length !== inputs.length) ||
          inputs.some(
            (input, index) =>
              input.id !== expectedIds[index] ||
              (expectedContents && input.content !== expectedContents[index]),
          )
        )
          throw new RunStateError(
            "CONFLICT",
            "Queue changed; review it before clearing",
          );
        await this.save(
          {
            ...previous,
            revision: previous.revision + 1,
            updatedAt: new Date().toISOString(),
            data: { ...previous.data, pendingInputs: [] },
          },
          "state",
        );
      },
      signal,
    );
  }

  release(
    sessionId: string,
    claimId: string,
    owner: string,
    signal?: AbortSignal,
    selectedMessageId?: string,
  ): Promise<void> {
    return this.serialize(
      sessionId,
      async () => {
        const held = this.claims.get(sessionId);
        for (const [messageId, claim] of held ?? [])
          if (
            claim.owner === owner &&
            claim.claimId === claimId &&
            (!selectedMessageId || selectedMessageId === messageId)
          )
            held!.delete(messageId);
        if (!held?.size) this.claims.delete(sessionId);
      },
      signal,
    );
  }

  events(sessionId: string): Promise<readonly RunJournalEvent[]> {
    return this.serialize(sessionId, async () =>
      structuredClone(await this.readEvents(sessionId)),
    );
  }
  append(raw: RunJournalEvent, signal?: AbortSignal): Promise<void> {
    return this.appendBatch([raw], signal);
  }
  appendBatch(
    raw: readonly RunJournalEvent[],
    signal?: AbortSignal,
  ): Promise<void> {
    const values = z
      .array(eventSchema)
      .parse(jsonCopy(raw)) as RunJournalEvent[];
    if (!values.length) return Promise.resolve();
    const sessionId = values[0]!.sessionId;
    if (values.some((value) => value.sessionId !== sessionId))
      return Promise.reject(
        new RunStateError(
          "UNAVAILABLE",
          "Journal batch must belong to one session",
        ),
      );
    return this.serialize(
      sessionId,
      async () => {
        this.assertNotDeleted(sessionId);
        const events = await this.readEvents(sessionId);
        let previous = events.at(-1);
        const appended: RunJournalEvent[] = [];
        for (const [index, value] of values.entries()) {
          if (index > 0 && value.seq !== values[index - 1]!.seq + 1)
            throw new RunStateError(
              "UNAVAILABLE",
              "Journal batch is not contiguous",
            );
          if (events[value.seq - 1]?.hash === value.hash) {
            // Idempotent prefixes still validate their supplied payload/hash;
            // a copied hash alone cannot authorize a different event body.
            this.assertEvent(value, events[value.seq - 2]);
            continue;
          }
          this.assertEvent(value, previous);
          appended.push(value);
          previous = value;
        }
        if (!appended.length) return;
        // Keep every original event/sequence/hash, with one durability barrier
        // for this contiguous batch rather than one open/sync per live chunk.
        const file = await open(this.eventPath(sessionId), "a");
        try {
          try {
            await file.writeFile(
              appended.map((value) => `${JSON.stringify(value)}\n`).join(""),
              "utf8",
            );
            await file.sync();
          } finally {
            await file.close();
          }
        } catch (error) {
          this.journals.delete(sessionId);
          this.journalFailures.set(sessionId, error);
          throw error;
        }
        this.journals.set(sessionId, [...events, ...appended]);
      },
      signal,
    );
  }

  erase(sessionId: string, signal?: AbortSignal): Promise<void> {
    return this.serialize(
      sessionId,
      async () => {
        await writeJson(join(this.root, `${sessionId}.deleted.json`), {
          version: 1,
          sessionId,
        });
        const revision = this.states.get(sessionId)?.revision ?? 0;
        this.deleted.add(sessionId);
        this.states.delete(sessionId);
        this.journals.delete(sessionId);
        this.journalFailures.delete(sessionId);
        this.claims.delete(sessionId);
        this.emit({ sessionId, revision, kind: "deleted" });
        await this.eraseFiles(sessionId);
      },
      signal,
    );
  }

  async flush(): Promise<void> {
    await this.flushState();
    if (this.journalFailures.size)
      throw new AggregateError(
        [...this.journalFailures.values()],
        "Run event storage requires recovery",
      );
  }
  private async flushState(): Promise<void> {
    await Promise.all(this.queues.values());
    if (this.failures.size)
      throw new AggregateError(
        [...this.failures.values()],
        "Run storage requires recovery",
      );
  }
  close(): Promise<void> {
    this.closed = true;
    return (this.closing ??= this.flush().finally(() => {
      this.listeners.clear();
      this.claims.clear();
    }));
  }

  private current(
    sessionId: string,
    revision: number,
  ): RunSessionSnapshot | undefined {
    this.assertNotDeleted(sessionId);
    const state = this.states.get(sessionId);
    if ((state?.revision ?? 0) !== revision)
      throw new RunStateError(
        "CONFLICT",
        "Execution state changed; reload it before committing",
      );
    return state;
  }
  // An atomic replacement can fail while the old snapshot is still intact.
  // Under the session queue, only a full match makes another write safe.
  private async unchanged(path: string, previous: RunSessionSnapshot | undefined) {
    try {
      const stored = JSON.parse(await readFile(path, "utf8"));
      return !!previous && isDeepStrictEqual(stored, jsonCopy(previous));
    } catch (error) {
      return !previous && (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }

  private async save(
    value: RunSessionSnapshot,
    kind: RunStateChange["kind"],
  ): Promise<RunSessionSnapshot> {
    const path = join(this.root, `${value.sessionId}.state.json`);
    const previous = this.states.get(value.sessionId);
    try {
      await writeJson(path, value);
    } catch (error) {
      if (!(await this.unchanged(path, previous)))
        this.failures.set(value.sessionId, error);
      throw error;
    }
    this.states.set(value.sessionId, value);
    if (
      previous?.data.run?.runId !== value.data.run?.runId ||
      (value.data.run && terminal(value.data.run.status))
    )
      this.claims.delete(value.sessionId);
    const held = this.claims.get(value.sessionId);
    for (const messageId of held?.keys() ?? [])
      if (!value.data.pendingInputs.some((message) => message.id === messageId))
        held!.delete(messageId);
    this.emit({ sessionId: value.sessionId, revision: value.revision, kind });
    return structuredClone(value);
  }
  private assertOpen(): void {
    if (!this.initialized || this.closed)
      throw new RunStateError("UNAVAILABLE", "Execution state is unavailable");
  }
  private assertNotDeleted(sessionId: string): void {
    if (this.deleted.has(sessionId))
      throw new RunStateError("DELETED", "Execution history was deleted");
  }
  private serialize<T>(
    sessionId: string,
    operation: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    this.assertOpen();
    id.parse(sessionId);
    const result = (this.queues.get(sessionId) ?? Promise.resolve()).then(
      () => {
        signal?.throwIfAborted();
        if (this.failures.has(sessionId))
          throw new RunStateError(
            "UNAVAILABLE",
            "Execution storage requires recovery",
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
  private emit(change: RunStateChange): void {
    for (const listener of this.listeners) {
      try {
        listener(structuredClone(change));
      } catch (error) {
        console.warn("Run state observer failed", error);
      }
    }
  }
  private eventPath(sessionId: string): string {
    return join(this.root, `${id.parse(sessionId)}.events.jsonl`);
  }
  private async eraseFiles(sessionId: string): Promise<void> {
    await Promise.all([
      rm(join(this.root, `${sessionId}.state.json`), { force: true }),
      rm(this.eventPath(sessionId), { force: true }),
    ]);
  }
  private async readEvents(
    sessionId: string,
  ): Promise<readonly RunJournalEvent[]> {
    if (this.deleted.has(sessionId)) return [];
    const cached = this.journals.get(sessionId);
    if (cached) return cached;
    const path = this.eventPath(sessionId);
    let content: string;
    try {
      content = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      content = "";
    }
    if (content && !content.endsWith("\n")) {
      content = content.slice(0, content.lastIndexOf("\n") + 1);
      await truncate(path, Buffer.byteLength(content, "utf8"));
    }
    const events = content
      .split("\n")
      .filter(Boolean)
      .map((line) => eventSchema.parse(JSON.parse(line)) as RunJournalEvent);
    events.forEach((event, index) => {
      if (event.sessionId !== sessionId)
        throw new RunStateError(
          "UNAVAILABLE",
          "Execution journal identity mismatch",
        );
      this.assertEvent(event, events[index - 1]);
    });
    if (this.journalFailures.has(sessionId)) {
      // Complete frames may have been written before sync or close rejected.
      // Make the verified prefix durable before a retry treats it as saved.
      const file = await open(path, "r+");
      try {
        await file.sync();
      } finally {
        await file.close();
      }
      this.journalFailures.delete(sessionId);
    }
    this.journals.set(sessionId, events);
    return events;
  }
  private assertEvent(
    event: RunJournalEvent,
    previous?: RunJournalEvent,
  ): void {
    const { hash, ...payload } = event;
    if (
      event.seq !== (previous?.seq ?? 0) + 1 ||
      event.previousHash !== (previous?.hash ?? null) ||
      hash !==
        createHash("sha256").update(JSON.stringify(payload)).digest("hex")
    )
      throw new RunStateError(
        "CONFLICT",
        "Execution journal sequence or hash does not match its committed history",
      );
  }
}

function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function terminal(
  status: NonNullable<RunSessionData["run"]>["status"],
): boolean {
  return ["completed", "cancelled", "failed", "interrupted"].includes(status);
}

function retainToolWait(
  data: RunSessionData,
  previous?: PersistedToolWait,
): RunSessionData {
  const { toolWait: _, ...base } = data;
  return previous && matchesToolWait(data, previous)
    ? { ...base, toolWait: previous }
    : base;
}
