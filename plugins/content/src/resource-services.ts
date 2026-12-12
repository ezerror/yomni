import { AsyncResource } from "node:async_hooks";
import { join } from "node:path";
import { z } from "zod";
import type {
  PluginContext,
  PluginService,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import {
  RESOURCE_CONTENT_READ_CONTRACT,
  RESOURCE_CONTENT_WRITE_CONTRACT,
  RESOURCE_CONTENT_PRESENTATION_CONTRACT,
} from "@yomni/contracts/resource-content";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { ResourceStore, type ResourceScope } from "./resource-store";
import type { AttachmentService } from "./attachment-service";

const pathSchema = z.object({ path: z.string().min(1).max(2000) }).strict();
const saveSchema = z
  .object({
    data: z.string().min(1),
    name: z.string().min(1).max(128),
    mimeType: z.string().min(3).max(128),
    metadata: z.record(z.unknown()).optional(),
  })
  .strict();
export function resourceServices(
  host: PluginContext,
  attachments: AttachmentService,
): Record<string, PluginService> {
  const store = new ResourceStore(join(host.storagePath, "resources"));
  // Metadata access is Content's declared infrastructure authority, not a tool's leaf permission budget.
  const infrastructure = new AsyncResource("ContentResourceMetadata");
  host.lifetime.defer(() => {
    infrastructure.emitDestroy();
  });
  async function conversation(
    context: ServiceCallContext,
  ): Promise<ConversationWorkflowSnapshot> {
    if (!context.sessionId || !host.services?.workflowQuery)
      throw new Error(
        "Choose an active conversation before using its resources",
      );
    const value = (await infrastructure.runInAsyncScope(() =>
      host.services!.workflowQuery!.call(
        "get",
        { args: [context.sessionId] },
        {
          ...(context.projectId ? { projectId: context.projectId } : {}),
          sessionId: context.sessionId!,
          signal: context.signal,
        },
      ),
    )) as ConversationWorkflowSnapshot | null;
    if (
      !value ||
      value.deletedAt ||
      value.id !== context.sessionId ||
      value.projectId !== context.projectId
    )
      throw new Error(
        "Choose an active conversation before using its resources",
      );
    return value;
  }
  const scope = (context: ServiceCallContext): ResourceScope => ({
    ...(context.projectId ? { projectId: context.projectId } : {}),
    sessionId: context.sessionId!,
  });
  const method = (
    permissions: readonly string[],
    readOnly: boolean,
    call: (input: unknown, context: ServiceCallContext) => Promise<unknown>,
  ) => ({
    requiredPermissions: permissions,
    call: async (input: unknown, context: ServiceCallContext) => {
      assertServiceCallPermissions(context, permissions, { readOnly });
      context.signal.throwIfAborted();
      host.signal.throwIfAborted();
      const result = await call(input, context);
      context.signal.throwIfAborted();
      return result;
    },
  });
  async function read(
    raw: unknown,
    context: ServiceCallContext,
    presentation = false,
  ) {
    const { path } = pathSchema.parse(raw);
    if (!path.startsWith("attachment:") && !store.owns(path)) return null;
    const current = await conversation(context);
    if (path.startsWith("attachment:")) {
      const id = path.slice(11);
      if (
        !/^[a-f0-9-]{36}$/i.test(id) ||
        ![...current.messages, ...(current.pendingInputs ?? [])].some(
          (message) =>
            (message.role === "user" || message.role === "tool") &&
            message.attachments?.some((file) => file.id === id),
        )
      )
        throw new Error("Choose an attachment from the current conversation");
      return attachments.bytes(id);
    }
    return store.read(
      path,
      scope(context),
      presentation ? undefined : context.caller,
    );
  }
  return {
    "yomni.content.resources-read": {
      ...RESOURCE_CONTENT_READ_CONTRACT,
      methods: {
        read: method(["yomni.fs.read"], true, (input, context) =>
          read(input, context),
        ),
      },
    },
    "yomni.content.resources-presentation": {
      ...RESOURCE_CONTENT_PRESENTATION_CONTRACT,
      methods: {
        read: method(["yomni.fs.read"], true, (input, context) =>
          read(input, context, true),
        ),
      },
    },
    "yomni.content.resources-write": {
      ...RESOURCE_CONTENT_WRITE_CONTRACT,
      methods: {
        prepare: method(["yomni.fs.write"], false, async (_input, context) => {
          await conversation(context);
          await store.prepare(context.caller, scope(context));
        }),
        save: method(["yomni.fs.write"], false, async (input, context) => {
          const value = saveSchema.parse(input);
          await conversation(context);
          return store.save(
            context.caller,
            scope(context),
            {
              data: value.data,
              name: value.name,
              mimeType: value.mimeType,
              ...(value.metadata ? { metadata: value.metadata } : {}),
            },
            context.signal,
          );
        }),
        remove: method(["yomni.fs.write"], false, async (input, context) => {
          const value = pathSchema.parse(input);
          await conversation(context);
          await store.remove(value.path, scope(context), context.caller);
        }),
      },
    },
  };
}
