import { z } from "zod";
import type {
  PluginContext,
  PluginService,
  ServiceCallScope,
  ServiceCallContext,
} from "@yomni/contracts";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import {
  COMPOSER_ATTACHMENTS_CONTRACT,
  COMPOSER_ATTACHMENT_DRAFT_TOPIC,
  type ComposerAttachmentDraft,
} from "@yomni/contracts/composer-attachments";

const input = z.union([
  z.object({
    attachmentId: z.string().uuid(),
    replaceAttachmentId: z.string().uuid().optional(),
  }).strict(),
  z.object({ removeAnnotationId: z.string().uuid() }).strict(),
]);
const scope = (context: ServiceCallContext): ServiceCallScope => ({
  ...(context.projectId ? { projectId: context.projectId } : {}),
  ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  signal: context.signal,
});

/** Composer owns draft routing; the platform only delivers an arbitrary acknowledged message. */
export function composerAttachments(host: PluginContext): PluginService {
  return {
    ...COMPOSER_ATTACHMENTS_CONTRACT,
    methods: {
      stage: {
        requiredPermissions: ["yomni.composer.write"],
        async call(raw, context) {
          assertServiceCallPermissions(context, ["yomni.composer.write"]);
          const value = input.parse(raw),
            delivery = host.services?.windowDelivery;
          if (!delivery)
            throw new Error(
              "Open the application window before changing its draft",
            );
          let change: Pick<ComposerAttachmentDraft, "projectId" | "sessionId"> &
            (
              | { attachment: import("@yomni/contracts").Attachment; replaceAttachmentId?: string }
              | { removeAnnotationId: string }
            );
          if ("attachmentId" in value) {
            const catalog = host.services?.attachmentCatalog;
            if (!catalog)
              throw new Error(
                "Enable Content before attaching files to a draft",
              );
            const { path: _path, ...attachment } = await new AttachmentClient(
              { catalog },
              scope(context),
            ).get(value.attachmentId);
            change = {
              attachment,
              ...(value.replaceAttachmentId ? { replaceAttachmentId: value.replaceAttachmentId } : {}),
            };
          } else change = value;
          const payload: ComposerAttachmentDraft = {
            ...change,
            ...(context.projectId ? { projectId: context.projectId } : {}),
            ...(context.sessionId ? { sessionId: context.sessionId } : {}),
          };
          const result = await delivery.call(
            "deliver",
            { topic: COMPOSER_ATTACHMENT_DRAFT_TOPIC, payload },
            scope(context),
          );
          if (
            !result ||
            typeof result !== "object" ||
            (result as { accepted?: unknown }).accepted !== true
          )
            throw new Error(
              "The composer draft could not be updated. Keep the application window open and try again.",
            );
          return { accepted: true };
        },
      },
    },
  };
}
