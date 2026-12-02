import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
} from "@yomni/contracts/plugin";
import {
  CONVERSATION_RECORDS_OWNER as OWNER,
  CONVERSATION_RECORDS_QUERY,
  CONVERSATION_RECORDS_WRITE,
} from "@yomni/contracts/conversation-records";
import manifest from "../yomni-manifest.json";
import {
  ConversationRecordStore,
  commitInput,
  createInput,
} from "./record-store";

const target = z
  .object({ id: z.string().uuid(), includeDeleted: z.boolean().optional() })
  .strict();
const removal = z
  .object({
    id: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
const query = z
  .object({
    projectId: z.string().min(1).nullable().optional(),
    includeDeleted: z.boolean().optional(),
  })
  .strict();
const cursor = z
  .object({
    id: z.string().uuid(),
    after: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
const operation = z
  .object({ id: z.string().uuid(), operationId: z.string().uuid() })
  .strict();
const outputPage = z.object({
  id: z.string().uuid(),
  messageId: z.string().min(1),
  offset: z.number().int().nonnegative(),
}).strict();

/** Activation owns the record log and its writers; projections and execution remain separate consumers. */
export const activate: PluginModule["activate"] = async (host) => {
  const records = new ConversationRecordStore(
    join(host.storagePath, "records"),
  );
  const calls = new Set<Promise<unknown>>();
  host.lifetime.defer(() => records.close());
  await records.initialize();
  host.signal.throwIfAborted();
  host.lifetime.finalize(async () => {
    await Promise.allSettled([...calls]);
    await records.flush();
  });
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    async call(input, scope) {
      scope.signal.throwIfAborted();
      const pending = Promise.resolve().then(() => {
        scope.signal.throwIfAborted();
        return call(input, scope);
      });
      calls.add(pending);
      try {
        return await pending;
      } finally {
        calls.delete(pending);
      }
    },
  });
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${OWNER}.query`]: {
        ...CONVERSATION_RECORDS_QUERY,
        methods: {
          list: method(`${OWNER}.read`, async (input) => {
            const value = query.parse(input);
            return records.list({
              ...(value.projectId !== undefined
                ? { projectId: value.projectId }
                : {}),
              ...(value.includeDeleted !== undefined
                ? { includeDeleted: value.includeDeleted }
                : {}),
            });
          }),
          get: method(`${OWNER}.read`, async (input) => {
            const value = target.parse(input);
            return records.get(value.id, value.includeDeleted);
          }),
          getSummary: method(`${OWNER}.read`, async (input) => {
            const value = target.parse(input);
            return records.getSummary(value.id, value.includeDeleted);
          }),
          getForDisplay: method(`${OWNER}.read`, async (input) => {
            const value = target.parse(input);
            return records.getForDisplay(value.id, value.includeDeleted);
          }),
          readToolOutput: method(`${OWNER}.read`, async (input, scope) => {
            const value = outputPage.parse(input);
            if (scope.sessionId && scope.sessionId !== value.id) return null;
            return records.readToolOutput(
              value.id,
              value.messageId,
              value.offset,
              scope.projectId,
            );
          }),
          events: method(`${OWNER}.read`, async (input) => {
            const value = cursor.parse(input);
            return records.events(value.id, value.after, value.limit);
          }),
          operation: method(`${OWNER}.read`, async (input) => {
            const value = operation.parse(input);
            return records.operation(value.id, value.operationId);
          }),
        },
        events: {
          changed: {
            completion: true,
            requiredPermissions: [`${OWNER}.read`],
            subscribe: (emit) => records.subscribe(emit),
          },
        },
      },
      [`${OWNER}.write`]: {
        ...CONVERSATION_RECORDS_WRITE,
        methods: {
          create: method(`${OWNER}.write`, async (input, scope) =>
            records.create(createInput.parse(input), scope.signal),
          ),
          commit: method(`${OWNER}.write`, async (input, scope) =>
            records.commit(commitInput.parse(input), scope.signal),
          ),
          remove: method(`${OWNER}.write`, async (input, scope) => {
            const value = removal.parse(input);
            return records.remove(
              value.id,
              value.expectedRevision,
              scope.signal,
            );
          }),
        },
      },
    },
  };
};
