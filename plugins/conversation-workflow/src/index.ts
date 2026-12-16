import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { z } from "zod";
import type { Attachment, AgentLaunchResolution, SessionId } from "@yomni/contracts";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
  ServiceCallScope,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import {
  CONVERSATION_WORKFLOW_OWNER as OWNER,
  CONVERSATION_WORKFLOW_QUERY,
  CONVERSATION_WORKFLOW_WRITE,
  CONVERSATION_WORKFLOW_RUNS,
  CONVERSATION_WORKFLOW_QUEUE,
  CONVERSATION_WORKFLOW_CLEANUPS,
  CONVERSATION_WORKFLOW_QUERY_METHODS,
  CONVERSATION_WORKFLOW_WRITE_METHODS,
  CONVERSATION_WORKFLOW_EXECUTION_METHODS,
  CONVERSATION_WORKFLOW_QUEUE_METHODS,
} from "@yomni/contracts/conversation-workflow";
import { conversationRecordsClient } from "@yomni/plugin-sdk/conversation-records";
import { runStateClient } from "@yomni/plugin-sdk/run-state";
import manifest from "../yomni-manifest.json";
import { ConversationWorkflow } from "./conversation-workflow";
import { WorkflowCleanupStore } from "./cleanup-store";
import { AGENT_SUPPORT_PROVIDER_CONTRACTS } from "@yomni/contracts/agent-support";

const argumentsInput = z.object({ args: z.array(z.unknown()) }).strict();
const outputPageArgs = z.tuple([
  z.string().uuid(),
  z.string().min(1),
  z.number().int().nonnegative(),
]);

export const activate: PluginModule["activate"] = async (host) => {
  const scopes = new AsyncLocalStorage<ServiceCallScope>();
  const calls = new Set<Promise<unknown>>();
  function scoped(handle: ServiceHandle): ServiceHandle {
    return {
      apiVersion: handle.apiVersion,
      call: (method, input, scope) =>
        handle.call(method, input, {
          ...(scopes.getStore() ?? { signal: host.signal }),
          ...scope,
        }),
      stream: (method, input, scope) =>
        handle.stream(method, input, {
          ...(scopes.getStore() ?? { signal: host.signal }),
          ...scope,
        }),
      subscribe: (event, scope) =>
        handle.subscribe(event, {
          ...(scopes.getStore() ?? { signal: host.signal }),
          ...scope,
        }),
    };
  }
  const handles = host.services!;
  const cleanup = new WorkflowCleanupStore(join(host.storagePath, "workflow"));
  host.lifetime.defer(() => cleanup.close());
  await cleanup.initialize();
  const workflow = new ConversationWorkflow({
    records: conversationRecordsClient({
      query: scoped(handles.recordsQuery!),
      write: scoped(handles.recordsWrite!),
    }),
    runs: runStateClient({
      query: scoped(handles.runQuery!),
      write: scoped(handles.runWrite!),
      journalQuery: scoped(handles.journalQuery!),
      journalWrite: scoped(handles.journalWrite!),
    }),
    cleanup,
    canReplaceInput: async (sessionId, projectId, input) => {
      const scope = {
        signal: scopes.getStore()?.signal ?? host.signal,
        sessionId,
        ...(projectId ? { projectId } : {}),
      };
      const handle =
        host.services?.modelCliCatalog ??
        (await host.selectService?.("modelCliCatalog", undefined, scope));
      if (!handle) throw new Error("Enable an agent provider and try again.");
      const result = await scoped(handle).call("canReplaceInput", input, scope);
      if (typeof result !== "boolean") throw new Error("Cannot check the agent session.");
      return result;
    },
    resolveLaunchApproval: async (agentId, projectId) => {
      const scope = {
        signal: scopes.getStore()?.signal ?? host.signal,
        ...(projectId ? { projectId } : {}),
      };
      const handle =
        host.services?.modelCliCatalog ??
        (await host.selectService?.("modelCliCatalog", undefined, scope));
      if (!handle) throw new Error("Enable an agent launch provider and try again.");
      const result = (await scoped(handle).call(
        "resolveLaunch",
        { agentId, surface: "chat" },
        scope,
      )) as AgentLaunchResolution;
      if (result?.surface !== "chat" || result.agentId !== agentId)
        throw new Error("Choose an available chat agent and try again.");
      const mode = result.approvalMode;
      if (result.adapterId && (mode === "ask" || mode === "smart" || mode === "full"))
        return {
          adapterId: result.adapterId,
          mode,
          ...(result.chatProfileId ? { profileId: result.chatProfileId } : {}),
        };
    },
    cleanupOwners: () =>
      (host.catalog?.list() ?? [])
        .filter((entry) =>
          Object.values(entry.manifest.provides ?? {}).some(
            (service) =>
              service.contract ===
                AGENT_SUPPORT_PROVIDER_CONTRACTS.cleanups.contract &&
              service.apiVersion === 1,
          ),
        )
        .map((entry) => entry.manifest.id),
    attachments: {
      validate: async (ids: readonly string[]) => {
        const handle = host.services?.attachmentCatalog;
        if (!handle)
          throw new Error(
            "Enable an attachment content provider before saving files",
          );
        for (const id of ids) {
          if (!(await scoped(handle).call("get", { id })))
            throw new Error("Attachment unavailable; choose the file again");
        }
      },
      clone: async (id: string) => {
        const handle = host.services?.attachments;
        if (!handle)
          throw new Error(
            "Enable an attachment content provider before copying a conversation with files",
          );
        return (await scoped(handle).call("clone", { id })) as Attachment;
      },
      remove: async (ids: readonly string[]) => {
        const handle = host.services?.attachments;
        if (!handle)
          throw new Error(
            "Enable an attachment content provider before removing copied files",
          );
        await scoped(handle).call("remove", { ids });
      },
    },
  });
  await workflow.initialize();
  // Optional content can become available after this owner has initialized.
  // Keep its durable cleanup queue and retry once when the provider changes.
  const ownerOperation = AsyncLocalStorage.snapshot();
  const contentChanges = host.catalog?.changes(host.signal);
  let contentRevision = "";
  const refreshContent = async () => {
    const providers = (host.catalog?.list() ?? []).filter((row) =>
      Object.values(row.manifest.provides ?? {}).some(
        (offer) =>
          offer.contract === manifest.consumes.attachments.contract &&
          offer.apiVersion === 1,
      ),
    );
    const revision = JSON.stringify(
      providers.map((row) => [
        row.manifest.id,
        row.enabled,
        row.available,
        row.generation,
        row.grantedPermissions,
      ]),
    );
    if (revision === contentRevision) return;
    contentRevision = revision;
    if (
      !providers.some((row) => row.enabled && row.available) ||
      !host.services?.attachments
    )
      return;
    const pending = ownerOperation(() => workflow.retryAttachmentCleanup());
    calls.add(pending);
    try {
      await pending;
    } catch (error) {
      if (!host.signal.aborted)
        console.warn("Attachment cleanup requires retry", error);
    } finally {
      calls.delete(pending);
    }
  };
  const watchingContent = (async () => {
    try {
      await refreshContent();
      if (contentChanges)
        for await (const _revision of contentChanges) await refreshContent();
    } catch (error) {
      if (!host.signal.aborted)
        console.warn("Attachment provider subscription ended", error);
    }
  })();
  host.lifetime.defer(async () => {
    await contentChanges?.return?.();
    await watchingContent;
  });
  const recordChanges = conversationRecordsClient({
    query: scoped(handles.recordsQuery!),
    write: scoped(handles.recordsWrite!),
  }).changes({ signal: host.lifetime.revokedSignal });
  const runChanges = runStateClient({
    query: scoped(handles.runQuery!),
    write: scoped(handles.runWrite!),
    journalQuery: scoped(handles.journalQuery!),
    journalWrite: scoped(handles.journalWrite!),
  }).changes({ signal: host.lifetime.revokedSignal });
  for (const [iterator, kind] of [
    [recordChanges, "record"],
    [runChanges, "run"],
  ] as const) {
    host.lifetime.defer(async () => {
      await iterator.return?.();
    });
    void (async () => {
      try {
        for await (const change of iterator) {
          if (kind === "run" && change.kind === "prepared") continue;
          if (kind === "record" && "releasedAttachmentRefs" in change) {
            const pending = workflow.recordAttachmentsChanged(
              change.id,
              change.releasedAttachmentRefs,
            );
            calls.add(pending);
            try {
              await pending;
            } catch (error) {
              if (!host.signal.aborted)
                console.warn("Attachment cleanup requires retry", error);
            } finally {
              calls.delete(pending);
            }
          }
          workflow.notifyChange({
            sessionId: ("id" in change
              ? change.id
              : change.sessionId) as import("@yomni/contracts").SessionId,
            ...(kind === "record" && change.kind === "deleted"
              ? { deleted: true }
              : {}),
          });
        }
      } catch (error) {
        if (!host.lifetime.revokedSignal.aborted)
          console.warn("Conversation catalog subscription ended", error);
      }
    })();
  }
  host.signal.throwIfAborted();
  host.lifetime.finalize(async () => {
    await Promise.allSettled(calls);
    await cleanup.close();
  });
  function methods(
    names: readonly string[],
    permission: string,
    timeoutMs: number,
  ): Record<string, PluginServiceMethod> {
    return Object.fromEntries(
      names.map((name) => [
        name,
        {
          timeoutMs,
          requiredPermissions: [permission],
          async call(input: unknown, context) {
            const args = argumentsInput.parse(input).args;
            context.signal.throwIfAborted();
            const scope: ServiceCallScope = {
              signal: context.signal,
              ...(context.projectId ? { projectId: context.projectId } : {}),
              ...(context.sessionId ? { sessionId: context.sessionId } : {}),
            };
            const pending = scopes.run(scope, async () => {
              context.signal.throwIfAborted();
              if (name === "readToolOutput") {
                const [id, messageId, offset] = outputPageArgs.parse(args);
                if (context.sessionId && context.sessionId !== id) return null;
                if (
                  context.projectId &&
                  (await workflow.getSummary(id as SessionId))?.projectId !==
                    context.projectId
                )
                  return null;
                return workflow.readToolOutput(id as SessionId, messageId, offset);
              }
              const operation = (
                workflow as unknown as Record<
                  string,
                  (...values: unknown[]) => unknown
                >
              )[name]!;
              return operation.apply(workflow, args);
            });
            calls.add(pending);
            try {
              return await pending;
            } finally {
              calls.delete(pending);
            }
          },
        } satisfies PluginServiceMethod,
      ]),
    );
  }
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${OWNER}.cleanups`]: {
        ...CONVERSATION_WORKFLOW_CLEANUPS,
        methods: {
          pending: {
            requiredPermissions: [`${OWNER}.cleanup`],
            call: async (_input, context) => {
              assertServiceCallPermissions(context, [`${OWNER}.cleanup`], {
                readOnly: true,
              });
              return (await workflow.pendingPluginCleanups()).filter(
                (item) =>
                  (!context.projectId ||
                    item.projectId === context.projectId) &&
                  (!context.sessionId || item.sessionId === context.sessionId),
              );
            },
          },
          acknowledge: {
            requiredPermissions: [`${OWNER}.cleanup`],
            call: async (input, context) => {
              assertServiceCallPermissions(context, [`${OWNER}.cleanup`]);
              const value = z
                .object({
                  sessionId: z.string().uuid(),
                  owner: z.string().min(1),
                })
                .strict()
                .parse(input);
              const pending = (await workflow.pendingPluginCleanups()).find(
                (item) => item.sessionId === value.sessionId,
              );
              if (
                pending &&
                ((context.projectId &&
                  pending.projectId !== context.projectId) ||
                  (context.sessionId &&
                    pending.sessionId !== context.sessionId))
              )
                throw new Error(
                  "Cleanup receipt belongs to another operation scope",
                );
              await workflow.acknowledgePluginCleanup(
                value.sessionId as import("@yomni/contracts").SessionId,
                value.owner,
              );
            },
          },
        },
        events: {
          changed: {
            completion: true,
            requiredPermissions: [`${OWNER}.cleanup`],
            subscribe: (emit) => workflow.onCleanupChanged(emit),
          },
        },
      },
      [`${OWNER}.query`]: {
        ...CONVERSATION_WORKFLOW_QUERY,
        methods: methods(
          CONVERSATION_WORKFLOW_QUERY_METHODS,
          `${OWNER}.read`,
          30_000,
        ),
        events: {
          changed: {
            completion: true,
            requiredPermissions: [`${OWNER}.read`],
            subscribe: (emit) => workflow.onChanged(emit),
          },
          created: {
            completion: true,
            requiredPermissions: [`${OWNER}.read`],
            subscribe: (emit) => workflow.onCreated(emit),
          },
        },
      },
      [`${OWNER}.write`]: {
        ...CONVERSATION_WORKFLOW_WRITE,
        methods: methods(
          CONVERSATION_WORKFLOW_WRITE_METHODS,
          `${OWNER}.write`,
          120_000,
        ),
      },
      [`${OWNER}.runs`]: {
        ...CONVERSATION_WORKFLOW_RUNS,
        methods: methods(
          CONVERSATION_WORKFLOW_EXECUTION_METHODS,
          `${OWNER}.write`,
          120_000,
        ),
      },
      [`${OWNER}.queue`]: {
        ...CONVERSATION_WORKFLOW_QUEUE,
        methods: methods(
          CONVERSATION_WORKFLOW_QUEUE_METHODS,
          `${OWNER}.write`,
          120_000,
        ),
      },
    },
  };
};
