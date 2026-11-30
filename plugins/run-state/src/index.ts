import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
} from "@yomni/contracts/plugin";
import {
  RUN_STATE_OWNER as OWNER,
  RUN_STATE_QUERY,
  RUN_STATE_WRITE,
  RUN_JOURNAL_QUERY,
  RUN_JOURNAL_WRITE,
  RUN_TOOL_WAIT,
  type RunJournalEvent,
  type RunSessionCommit,
  type PrepareRunCommit,
  type RunSessionData,
  type ToolWaitDecision,
  type ToolWaitIntent,
} from "@yomni/contracts/run-state";
import manifest from "../yomni-manifest.json";
import {
  RunStateStore,
  acknowledgeSchema,
  toolWaitDecision,
  toolWaitIdentity,
  toolWaitIntent,
} from "./store";

const target = z.object({ sessionId: z.string().uuid() }).strict();
const claim = target
  .extend({ messageIds: z.array(z.string().min(1)) })
  .strict();
const release = target
  .extend({ claimId: z.string().uuid(), messageId: z.string().optional() })
  .strict();
const draft = target
  .extend({
    runId: z.string().uuid(),
    draft: z
      .object({
        content: z.string().optional(),
        thinking: z.string().optional(),
        metrics: z.record(z.unknown()).optional(),
      })
      .strict(),
  })
  .strict();
const empty = z.object({}).strict();

/** Owns execution data, native journal and prepared result intents; coordination consumes public record services. */
export const activate: PluginModule["activate"] = async (host) => {
  const store = new RunStateStore(join(host.storagePath, "state"));
  const calls = new Set<Promise<unknown>>();
  host.lifetime.defer(() => store.close());
  await store.initialize();
  host.signal.throwIfAborted();
  host.lifetime.finalize(async () => {
    await Promise.allSettled(calls);
    await store.flush();
  });
  const method = (
    permission: string,
    execute: PluginServiceMethod["call"],
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    async call(input, scope) {
      scope.signal.throwIfAborted();
      const pending = Promise.resolve().then(() => {
        scope.signal.throwIfAborted();
        return execute(input, scope);
      });
      calls.add(pending);
      try {
        return await pending;
      } finally {
        calls.delete(pending);
      }
    },
  });
  const read = (execute: PluginServiceMethod["call"]) =>
    method(`${OWNER}.read`, execute);
  const write = (execute: PluginServiceMethod["call"]) =>
    method(`${OWNER}.write`, execute);
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${OWNER}.tool-wait`]: {
        ...RUN_TOOL_WAIT,
        methods: {
          park: method(`${OWNER}.tool-wait`, async (input, scope) => {
            const intent = toolWaitIntent.parse(input) as ToolWaitIntent;
            if (scope.sessionId !== intent.sessionId)
              throw new Error("Tool wait requires its original session scope");
            return store.parkToolWait(
              intent,
              scope.caller,
              scope.projectId,
              scope.signal,
            );
          }),
          decide: method(`${OWNER}.tool-wait`, async (input, scope) => {
            const { decision, ...identity } = toolWaitIdentity
              .extend({
                decision: toolWaitDecision,
                fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
              })
              .strict()
              .parse(input);
            if (scope.sessionId !== identity.sessionId)
              throw new Error("Tool wait requires its original session scope");
            return store.decideToolWait(
              identity,
              scope.caller,
              scope.projectId,
              decision as ToolWaitDecision,
              scope.signal,
            );
          }),
        },
      },
      [`${OWNER}.query`]: {
        ...RUN_STATE_QUERY,
        methods: {
          get: {
            ...read(async (input) => store.get(target.parse(input).sessionId)),
            completion: true,
          },
          list: read(async (input) => {
            empty.parse(input);
            return store.list();
          }),
          pending: read(async (input, scope) => {
            empty.parse(input);
            return store.pending(scope.caller);
          }),
          queueView: read(async (input) =>
            store.queueView(target.parse(input).sessionId),
          ),
        },
        events: {
          changed: {
            completion: true,
            requiredPermissions: [`${OWNER}.read`],
            subscribe: (emit) => store.subscribe(emit),
          },
        },
      },
      [`${OWNER}.write`]: {
        ...RUN_STATE_WRITE,
        methods: {
          commit: write(async (input, scope) =>
            store.commit(input as RunSessionCommit, scope.signal),
          ),
          prepare: write(async (input, scope) =>
            store.prepare(
              input as PrepareRunCommit,
              scope.caller,
              scope.signal,
            ),
          ),
          acknowledge: write(async (input, scope) =>
            store.acknowledge(
              acknowledgeSchema.parse(input),
              scope.caller,
              scope.signal,
            ),
          ),
          updateDraft: write(async (input, scope) => {
            const value = draft.parse(input);
            return store.updateDraft(
              value.sessionId,
              value.runId,
              value.draft,
              scope.signal,
            );
          }),
          claim: write(async (input, scope) => {
            const value = claim.parse(input);
            return store.claim(
              value.sessionId,
              value.messageIds,
              scope.caller,
              scope.signal,
            );
          }),
          release: write(async (input, scope) => {
            const value = release.parse(input);
            return store.release(
              value.sessionId,
              value.claimId,
              scope.caller,
              scope.signal,
              value.messageId,
            );
          }),
          erase: write(async (input, scope) =>
            store.erase(target.parse(input).sessionId, scope.signal),
          ),
          enqueue: write(async (input, scope) => {
            const value = target
              .extend({ message: z.unknown() })
              .strict()
              .parse(input);
            return store.enqueue(
              value.sessionId,
              value.message as RunSessionData["pendingInputs"][number],
              scope.signal,
            );
          }),
          readQueue: write(async (input, scope) => {
            const value = target
              .extend({
                options: z
                  .object({
                    claim: z.boolean().optional(),
                    limit: z.number().int().nonnegative().optional(),
                    mode: z.enum(["all", "steer"]).optional(),
                    closeIfEmpty: z.boolean().optional(),
                  })
                  .strict(),
              })
              .strict()
              .parse(input);
            return store.readQueue(
              value.sessionId,
              scope.caller,
              {
                ...(value.options.claim !== undefined
                  ? { claim: value.options.claim }
                  : {}),
                ...(value.options.limit !== undefined
                  ? { limit: value.options.limit }
                  : {}),
                ...(value.options.mode !== undefined
                  ? { mode: value.options.mode }
                  : {}),
                ...(value.options.closeIfEmpty !== undefined
                  ? { closeIfEmpty: value.options.closeIfEmpty }
                  : {}),
              },
              scope.signal,
            );
          }),
          changeQueue: write(async (input, scope) => {
            const value = target
              .extend({
                messageId: z.string(),
                change: z
                  .object({
                    content: z.string().optional(),
                    remove: z.boolean().optional(),
                    move: z.enum(["up", "down"]).optional(),
                    steer: z.literal(true).optional(),
                  })
                  .strict(),
              })
              .strict()
              .parse(input);
            return store.changeQueue(
              value.sessionId,
              value.messageId,
              {
                ...(value.change.content !== undefined
                  ? { content: value.change.content }
                  : {}),
                ...(value.change.remove !== undefined
                  ? { remove: value.change.remove }
                  : {}),
                ...(value.change.move !== undefined
                  ? { move: value.change.move }
                  : {}),
                ...(value.change.steer !== undefined
                  ? { steer: value.change.steer }
                  : {}),
              },
              scope.signal,
            );
          }),
          clearQueue: write(async (input, scope) => {
            const value = target
              .extend({
                expectedIds: z.array(z.string()),
                expectedContents: z.array(z.string()).optional(),
              })
              .strict()
              .parse(input);
            return store.clearQueue(
              value.sessionId,
              value.expectedIds,
              value.expectedContents,
              scope.signal,
            );
          }),
        },
      },
      [`${OWNER}.journal-query`]: {
        ...RUN_JOURNAL_QUERY,
        methods: {
          list: read(async (input) =>
            store.events(target.parse(input).sessionId),
          ),
        },
      },
      [`${OWNER}.journal-write`]: {
        ...RUN_JOURNAL_WRITE,
        methods: {
          append: write(async (input, scope) => {
            const value = z
              .object({ event: z.unknown() })
              .strict()
              .parse(input);
            return store.append(value.event as RunJournalEvent, scope.signal);
          }),
          appendBatch: write(async (input, scope) => {
            const value = z
              .object({ events: z.array(z.unknown()) })
              .strict()
              .parse(input);
            return store.appendBatch(
              value.events as RunJournalEvent[],
              scope.signal,
            );
          }),
        },
      },
    },
  };
};
