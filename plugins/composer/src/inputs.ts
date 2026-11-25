import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  PluginContext,
  PluginService,
  ServiceHandle,
  ServiceCallContext,
  ServiceCallScope,
} from "@yomni/contracts/plugin";
import {
  COMPOSER_QUERY_CONTRACT,
  COMPOSER_OPERATIONS_CONTRACT,
  COMPOSER_SOURCE_CONTRACT,
  type ComposerInvocation,
  type ComposerSourceCatalog,
  type ComposerOwnedDescriptor,
} from "@yomni/contracts/composer";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import {
  composerDescriptorSchema,
  composerRequestSchema,
  composerOutputSchemas,
} from "@yomni/plugin-sdk/composer-source";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import type { SessionId } from "@yomni/contracts";
const invocation = z
  .object({
    id: z.string().min(1).max(200),
    operation: z.enum(["search", "execute", "resolve", "submit"]),
    request: composerRequestSchema,
    requestId: z.string().uuid().optional(),
  })
  .strict();
const sourceCatalog = z
  .object({
    revision: z.string().min(1),
    definitions: z.array(
      composerDescriptorSchema.extend({
        requiredPermissions: z.array(z.string()),
      }),
    ),
  })
  .strict();
const scope = (context: ServiceCallContext): ServiceCallScope => ({
  ...(context.projectId ? { projectId: context.projectId } : {}),
  ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  signal: context.signal,
});
/** Directory, operation cancellation and conversation effects live in this owner, never in a native window. */
export function createComposerInputs(host: PluginContext) {
  const activation = new AsyncResource("composer activation");
  const privateRun = <T>(operation: () => T) =>
    activation.runInAsyncScope(operation);
  host.lifetime.defer(() => {
    activation.emitDestroy();
  });
  const calls = new Set<AbortController>(),
    callerCalls = new WeakMap<AbortSignal, Map<string, AbortController>>();
  host.lifetime.defer(() => {
    for (const call of calls) call.abort(new Error("Composer stopped"));
    calls.clear();
  });
  const workflow = conversationWorkflowClient({
    query: host.services!.workflowQuery!,
    ...(host.services?.workflowWrite
      ? { write: host.services.workflowWrite }
      : {}),
  });
  async function directory(
    context: ServiceCallContext,
    definitionId?: string,
    ownedBy?: string,
  ) {
    context.signal.throwIfAborted();
    const catalog = host.catalog?.list() ?? [];
    const sources: Promise<{
      owner: string;
      handle: ServiceHandle;
      catalog: ComposerSourceCatalog;
    }>[] = [];
    const sourceScope = scope(context);
    for (const row of catalog) {
      if (!row.enabled || (!row.available && !row.demandable)) continue;
      const owner = row.manifest.id;
      if (ownedBy && ownedBy !== owner) continue;
      if (definitionId && !definitionId.startsWith(owner + ".")) continue;
      for (const [service, offer] of Object.entries(
        row.manifest.provides ?? {},
      )) {
        if (
          offer.contract !== COMPOSER_SOURCE_CONTRACT.contract ||
          offer.apiVersion !== 1 ||
          (offer.transport ?? "clone") !== "clone"
        )
          continue;
        sources.push(
          privateRun(async () => {
            const handle = await host.selectService!(
              "sources",
              { provider: owner, service },
              sourceScope,
            );
            const value = sourceCatalog.parse(
              await handle.call("catalog", {}, sourceScope),
            ) as ComposerSourceCatalog;
            return { owner, handle, catalog: value };
          }),
        );
      }
    }
    const seen = new Set<string>();
    return (await Promise.all(sources)).flatMap(
      ({ owner, handle, catalog: value }) =>
        value.definitions.map((definition) => {
          if (!definition.id.startsWith(owner + "."))
            throw new Error("Invalid composer source ownership");
          if (seen.has(definition.id))
            throw new Error("Multiple sources publish the same composer entry");
          seen.add(definition.id);
          return { definition, owner, handle, revision: value.revision };
        }),
    );
  }
  async function list(
    context: ServiceCallContext,
  ): Promise<ComposerOwnedDescriptor[]> {
    return (await directory(context)).map(
      ({ definition: { requiredPermissions, ...definition }, owner }) => ({
        ...definition,
        owner,
      }),
    );
  }
  async function conversation(context: ServiceCallContext) {
    if (!context.sessionId) return undefined;
    const value = await privateRun(() =>
      workflow.withScope(scope(context)).get(context.sessionId as SessionId),
    );
    if (!value || value.deletedAt || value.projectId !== context.projectId)
      throw new Error("Conversation unavailable in this scope");
    if (value.scheduledSource?.workspace?.released)
      throw new Error(
        "The task workspace was released; open another conversation before using its input actions",
      );
    return value;
  }
  async function call(raw: unknown, context: ServiceCallContext) {
    const input = invocation.parse(raw) as ComposerInvocation;
    assertServiceCallPermissions(context, ["yomni.composer.write"], {
      readOnly: input.operation === "search" || input.operation === "resolve",
    });
    const controller = new AbortController(),
      signal = AbortSignal.any([
        host.signal,
        context.signal,
        controller.signal,
      ]);
    const own = context.ownerSignal;
    if (!own)
      throw new Error("Composer operations require an active plugin consumer");
    let map = callerCalls.get(own);
    if (!map) {
      map = new Map();
      callerCalls.set(own, map);
    }
    if (input.requestId && map.has(input.requestId))
      throw new Error("Duplicate composer request");
    if (input.requestId) map.set(input.requestId, controller);
    calls.add(controller);
    const current = { ...context, signal };
    try {
      await conversation(current);
      const entry = (await directory(current, input.id)).find(
        (item) => item.definition.id === input.id,
      );
      if (!entry) throw new Error("Enable this input provider and retry");
      const binding = {
        ...(context.projectId ? { projectId: context.projectId } : {}),
        ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      };
      let workspacePath: string | undefined;
      if (context.projectId || context.sessionId) {
        const handle = host.services?.workspaceContext;
        if (!handle)
          throw new Error(
            "Enable conversation workspaces before using scoped input actions",
          );
        workspacePath = (
          await privateRun(() =>
            new ConversationWorkspaceClient(handle).context(
              binding,
              scope(current),
            ),
          )
        ).path;
      }
      const result = await entry.handle.call(
        "call",
        {
          ...input,
          revision: entry.revision,
          context: {
            operationId: input.requestId ?? randomUUID(),
            ...(workspacePath ? { workspacePath } : {}),
          },
        },
        scope(current),
      );
      signal.throwIfAborted();
      const output = composerOutputSchemas[input.operation].parse(result);
      if (input.operation === "execute" && Array.isArray(output)) {
        const messages = output.filter(
          (edit): edit is { type: "appendMessage"; text: string } =>
            edit.type === "appendMessage",
        );
        if (messages.length) {
          if (!context.sessionId)
            throw new Error("Open a conversation before running this command");
          if (!host.services?.workflowWrite)
            throw new Error(
              "Enable conversation writing before running this command",
            );
          for (const message of messages)
            await privateRun(() =>
              workflow
                .withScope(scope(current))
                .appendUiMessage(
                  context.sessionId as SessionId,
                  context.projectId,
                  {
                    id: randomUUID(),
                    role: "assistant",
                    content: message.text,
                    createdAt: new Date().toISOString(),
                  },
                ),
            );
        }
      }
      if (input.operation === "submit" && output && "sessionId" in output) {
        const value = await privateRun(() =>
          workflow.withScope(scope(current)).get(output.sessionId as SessionId),
        );
        if (
          !value ||
          value.projectId !== context.projectId ||
          value.scheduledSource?.owner !== entry.owner ||
          value.run?.runId !== output.runId
        )
          throw new Error("Submission receipt ownership mismatch");
      }
      return output;
    } finally {
      if (input.requestId && map.get(input.requestId) === controller)
        map.delete(input.requestId);
      calls.delete(controller);
    }
  }
  const services: Record<string, PluginService> = {
    "yomni.composer.query": {
      ...COMPOSER_QUERY_CONTRACT,
      methods: {
        list: {
          requiredPermissions: ["yomni.composer.read"],
          call: async (raw, context) => {
            z.object({}).strict().parse(raw);
            assertServiceCallPermissions(context, ["yomni.composer.read"], {
              readOnly: true,
            });
            return list(context);
          },
        },
      },
    },
    "yomni.composer.operations": {
      ...COMPOSER_OPERATIONS_CONTRACT,
      methods: {
        call: {
          requiredPermissions: ["yomni.composer.write"],
          timeoutMs: 120000,
          call,
        },
        cancel: {
          requiredPermissions: ["yomni.composer.write"],
          call: async (raw, context) => {
            assertServiceCallPermissions(context, ["yomni.composer.write"]);
            const { requestId } = z
              .object({ requestId: z.string().uuid() })
              .strict()
              .parse(raw);
            if (context.ownerSignal)
              callerCalls
                .get(context.ownerSignal)
                ?.get(requestId)
                ?.abort(new Error("Composer operation cancelled"));
          },
        },
      },
    },
  };
  return {
    services,
    list,
    async ownsReference(id: string, context: ServiceCallContext) {
      return (await directory(context, id, context.caller)).some(
        ({ definition }) =>
          definition.id === id && definition.kind === "mentionProvider",
      );
    },
  };
}
