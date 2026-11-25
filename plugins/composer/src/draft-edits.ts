import { z } from "zod";
import {
  COMPOSER_DRAFT_EDITS_CONTRACT,
  COMPOSER_DRAFT_EDIT_TOPIC,
  COMPOSER_WRITE_PERMISSION,
  type ComposerDraftEditResult,
  type ScopedComposerDraftEdit,
} from "@yomni/contracts/composer-drafts";
import type {
  PluginContext,
  PluginService,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";

const text = z
  .string()
  .max(96_000)
  .refine((value) => !!value.trim());
const editSchema = z.union([
  z
    .object({
      text,
      textWhenEmpty: text.optional(),
      submitIfEmpty: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      reference: z
        .object({
          providerId: z.string().min(1).max(200),
          resourceId: z.string().min(1).max(512),
          title: z.string().trim().min(1).max(200),
          revision: z.string().min(1).max(200).optional(),
        })
        .strict(),
    })
    .strict(),
]);
const permissions = [COMPOSER_WRITE_PERMISSION] as const;

export function composerDraftEdits(
  host: PluginContext,
  ownsReference: (id: string, context: ServiceCallContext) => Promise<boolean>,
): PluginService {
  return {
    ...COMPOSER_DRAFT_EDITS_CONTRACT,
    methods: {
      apply: {
        requiredPermissions: permissions,
        async call(input, context): Promise<ComposerDraftEditResult> {
          assertServiceCallPermissions(context, permissions);
          const edit = editSchema.parse(input);
          if (
            "reference" in edit &&
            !(await ownsReference(edit.reference.providerId, context))
          ) {
            throw new Error(
              "Choose a reference provided by the calling plugin",
            );
          }
          const delivery = host.services?.windowDelivery;
          if (!delivery)
            throw new Error(
              "Open the application window before changing its draft",
            );
          const scope = {
            ...(context.projectId ? { projectId: context.projectId } : {}),
            ...(context.sessionId ? { sessionId: context.sessionId } : {}),
          };
          const payload: ScopedComposerDraftEdit =
            "reference" in edit
              ? {
                  ...scope,
                  reference: {
                    providerId: edit.reference.providerId,
                    resourceId: edit.reference.resourceId,
                    title: edit.reference.title,
                    ...(edit.reference.revision
                      ? { revision: edit.reference.revision }
                      : {}),
                  },
                }
              : {
                  ...scope,
                  text: edit.text,
                  ...(edit.textWhenEmpty
                    ? { textWhenEmpty: edit.textWhenEmpty }
                    : {}),
                  ...(edit.submitIfEmpty ? { submitIfEmpty: true } : {}),
                };
          const result = (await delivery.call(
            "deliver",
            { topic: COMPOSER_DRAFT_EDIT_TOPIC, payload },
            { ...scope, signal: context.signal },
          )) as Partial<ComposerDraftEditResult> | undefined;
          if (result?.status !== "staged" && result?.status !== "submitted") {
            throw new Error(
              "The composer draft could not be updated. Open the conversation and try again.",
            );
          }
          return { status: result.status };
        },
      },
    },
  };
}
