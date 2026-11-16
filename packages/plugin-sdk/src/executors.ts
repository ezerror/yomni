import type {
  ConversationExecutorDefinition,
  ConversationExecutorSourceCatalog,
  PluginContext,
  PluginService,
  ServiceCallScope,
} from "@yomni/contracts";
import {
  EXECUTOR_READ_PERMISSION,
  EXECUTOR_SOURCE_CONTRACT,
} from "@yomni/contracts";
import { assertServiceCallPermissions } from "./service-authority";
import { withYomniOperationContext } from "./yomni-binding";
export {
  EXECUTOR_READ_PERMISSION,
  EXECUTOR_SOURCE_CONTRACT,
} from "@yomni/contracts";

export interface ExecutorSource {
  /** Announce changes affecting list or resolve in this scope; static sources may omit. */
  subscribe?(listener: () => void, scope: ServiceCallScope): () => void;
  list(scope: ServiceCallScope): Promise<ConversationExecutorSourceCatalog>;
  resolve(
    id: string,
    scope: ServiceCallScope,
  ): Promise<ConversationExecutorDefinition>;
}

/** Callbacks stay with their source. The public catalog receives plain descriptions and definitions. */
export function createExecutorSource(
  host: PluginContext,
  source: ExecutorSource,
): PluginService {
  return {
    ...EXECUTOR_SOURCE_CONTRACT,
    events: {
      changed: {
        requiredPermissions: [EXECUTOR_READ_PERMISSION],
        subscribe: (emit, context) => {
          assertServiceCallPermissions(context, [EXECUTOR_READ_PERMISSION], {
            readOnly: true,
          });
          return (
            source.subscribe?.(() => emit({}), {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              ...(context.sessionId ? { sessionId: context.sessionId } : {}),
              signal: context.signal,
            }) ?? (() => {})
          );
        },
      },
    },
    methods: Object.fromEntries(
      ["list", "resolve"].map((method) => [
        method,
        {
          requiredPermissions: [EXECUTOR_READ_PERMISSION],
          async call(
            input: unknown,
            context: import("@yomni/contracts").ServiceCallContext,
          ) {
            assertServiceCallPermissions(context, [EXECUTOR_READ_PERMISSION], {
              readOnly: true,
            });
            const scope = {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              ...(context.sessionId ? { sessionId: context.sessionId } : {}),
              signal: context.signal,
            };
            return withYomniOperationContext(
              host,
              { ...scope, sessionId: context.sessionId ?? "", runId: "" },
              async () => {
                if (method === "list")
                  return structuredClone(await source.list(scope));
                const id = (input as { id?: unknown })?.id;
                if (typeof id !== "string" || !id)
                  throw new Error("Choose an available agent or team");
                return structuredClone(await source.resolve(id, scope));
              },
            );
          },
        },
      ]),
    ),
  };
}

export { ExecutorCatalogClient } from "./executors-client";
