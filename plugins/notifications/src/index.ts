import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type {
  NotificationInput,
  NotificationActionValues,
} from "@yomni/contracts/notifications-entry";
import {
  NOTIFICATIONS_QUERY,
  NOTIFICATIONS_MANAGEMENT,
  NOTIFICATIONS_PUBLISHER,
  NOTIFICATIONS_PENDING,
} from "@yomni/contracts/notifications-entry";
import { assertServiceCallPermissions, definePlugin } from "@yomni/plugin-sdk";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import { declaredTools } from "@yomni/plugin-sdk/agent";
import manifest from "../yomni-manifest.json";
import { NotificationsOwner, clientIdSchema, anchorSchema } from "./owner";
import { notificationInputSchema } from "./notification-service";
import { conversationNotification } from "./publish";
import { inboxUi } from "./inbox-ui";

const empty = z.object({}).strict();
const id = z.string().uuid();
const presentation = z
  .object({
    clientId: clientIdSchema,
    open: z.boolean(),
    anchor: anchorSchema.optional(),
  })
  .strict();
export const activate: PluginModule["activate"] = async (host) => {
  const owner = new NotificationsOwner(host);
  await owner.initialize();
  const method = (
    permission: string,
    readOnly: boolean,
    call: (raw: unknown, context: ServiceCallContext) => unknown,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    timeoutMs: 30_000,
    async call(raw, context) {
      assertServiceCallPermissions(context, [permission], { readOnly });
      return call(raw, context);
    },
  });
  const read = (call: (raw: unknown, context: ServiceCallContext) => unknown) =>
    method("yomni.notifications.read", true, call);
  const manage = (
    call: (raw: unknown, context: ServiceCallContext) => unknown,
  ) => method("yomni.notifications.manage", false, call);
  const publish = (
    call: (raw: unknown, context: ServiceCallContext) => unknown,
  ) => method("yomni.notifications.show", false, call);
  const command = manifest.declarations.provides.commands[0]!;
  const plugin = await definePlugin((yomni) =>
    yomni.command.register({
      ...command,
      visibility: "public",
      async run(raw, execution) {
        return owner.service.publish(
          host.pluginId,
          manifest.title,
          conversationNotification(
            raw as { title: string; body: string },
            execution.context.sessionId,
          ),
          execution.context.projectId,
        );
      },
    }),
  ).activate(host);
  return toolProviderContributions(host, {
    ...plugin,
    renderers: [inboxUi(owner, host)],
    slotContributions: manifest.declarations.consumes
      .slots as import("@yomni/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      ...plugin?.services,
      "yomni.notifications.query": {
        ...NOTIFICATIONS_QUERY,
        methods: {
          snapshot: read((raw) => {
            empty.parse(raw);
            return owner.service.snapshot();
          }),
          overlay: read((raw) =>
            owner.presentations.state(
              z.object({ clientId: clientIdSchema }).strict().parse(raw)
                .clientId,
            ),
          ),
        },
        events: {
          changed: {
            completion: true,
            requiredPermissions: ["yomni.notifications.read"],
            subscribe: (emit) => owner.onChanged(emit),
          },
          presentation: {
            requiredPermissions: ["yomni.notifications.read"],
            subscribe: (emit) => owner.presentations.subscribe(emit),
          },
          navigate: {
            requiredPermissions: ["yomni.notifications.read"],
            subscribe: (emit) => owner.onNavigate(emit),
          },
        },
      },
      "yomni.notifications.management": {
        ...NOTIFICATIONS_MANAGEMENT,
        methods: {
          action: manage((raw, context) => {
            const input = z
              .object({
                id,
                actionId: z.string().min(1).max(200),
                values: z.unknown(),
              })
              .strict()
              .parse(raw);
            return owner.service.action(
              input.id,
              input.actionId,
              input.values as NotificationActionValues,
              context.signal,
            );
          }),
          change: manage((raw) => {
            const input = z
              .object({
                id,
                operation: z.enum(["read", "remove", "open"]),
                clientId: clientIdSchema.optional(),
              })
              .strict()
              .parse(raw);
            return owner.change(input.id, input.operation, input.clientId);
          }),
          readAll: manage((raw) => {
            empty.parse(raw);
            return owner.readAll();
          }),
          clearRead: manage((raw) => {
            empty.parse(raw);
            return owner.clearRead();
          }),
          preferences: manage((raw) => owner.preferences(raw)),
          context: manage((raw) => owner.context(raw)),
          center: manage((raw) => {
            const input = presentation.parse(raw);
            return owner.presentations.center(
              input.clientId,
              input.open,
              input.anchor,
            );
          }),
          preview: manage((raw) => {
            const input = presentation.parse(raw);
            return owner.presentations.preview(
              input.clientId,
              input.open,
              input.anchor,
            );
          }),
          dismiss: manage((raw) => {
            const input = z
              .object({ clientId: clientIdSchema, id: id.optional() })
              .strict()
              .parse(raw);
            return owner.presentations.dismiss(input.clientId, input.id);
          }),
          fitBanner: manage((raw) => {
            const input = z
              .object({
                clientId: clientIdSchema,
                height: z.number().finite().min(80).max(570),
              })
              .strict()
              .parse(raw);
            return owner.presentations.fit(input.clientId, input.height);
          }),
          settings: manage((raw) =>
            owner.settings(
              z.object({ clientId: clientIdSchema }).strict().parse(raw)
                .clientId,
            ),
          ),
          releaseContext: manage((raw) =>
            owner.presentations.release(
              z.object({ clientId: clientIdSchema }).strict().parse(raw)
                .clientId,
            ),
          ),
        },
      },
      "yomni.notifications.publisher": {
        ...NOTIFICATIONS_PUBLISHER,
        methods: {
          publish: publish((raw, context) =>
            owner.publish(
              notificationInputSchema.parse(raw) as NotificationInput,
              context,
            ),
          ),
          update: publish((raw, context) => {
            const input = z
              .object({ id, patch: z.unknown() })
              .strict()
              .parse(raw);
            return owner.service.update(
              context.caller,
              input.id,
              input.patch as Partial<
                Pick<NotificationInput, "title" | "body" | "pending">
              >,
              context.projectId,
            );
          }),
          settle: publish((raw, context) =>
            owner.service.settle(
              context.caller,
              z
                .object({ key: z.string().min(1).max(200) })
                .strict()
                .parse(raw).key,
              context.projectId,
            ),
          ),
        },
      },
      "yomni.notifications.pending": {
        ...NOTIFICATIONS_PENDING,
        methods: {
          publish: {
            requiredPermissions: ["yomni.notifications.show"],
            timeoutMs: 0,
            call: async () => {
              throw new Error(
                "Open a notification activity stream before publishing a pending request",
              );
            },
            async *stream(raw, context) {
              assertServiceCallPermissions(context, [
                "yomni.notifications.show",
              ]);
              const notice = await owner.publish(
                {
                  ...notificationInputSchema.parse(raw),
                  pending: true,
                } as NotificationInput,
                context,
              );
              try {
                yield notice;
                await new Promise<void>((resolve) => {
                  if (context.signal.aborted) resolve();
                  else
                    context.signal.addEventListener("abort", () => resolve(), {
                      once: true,
                    });
                });
              } finally {
                await owner.service.settleNotice(
                  context.caller,
                  notice.id,
                  context.projectId,
                );
              }
            },
          },
        },
      },
    },
    tools: declaredTools(manifest).map((definition) => ({
      definition,
      execute: (raw, context) =>
        owner.service.publish(
          host.pluginId,
          manifest.title,
          conversationNotification(
            raw as { title: string; body: string },
            context.sessionId,
          ),
          context.projectId,
        ),
    })),
  });
};
