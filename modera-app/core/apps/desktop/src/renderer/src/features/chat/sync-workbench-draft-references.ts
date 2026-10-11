import { z } from "zod";
import type {
  ComposerContextReference,
  NativeComposerDraftBinding,
  PluginUiRequest,
  PluginUiView,
} from "@modera/contracts";

const referenceSchema = z
  .object({
    providerId: z.string().min(1).max(200),
    resourceId: z.string().min(1).max(2000),
    revision: z.string().min(1).max(200),
  })
  .strict();
const replyReferenceSchema = referenceSchema.extend({
  title: z.string().min(1).max(200),
  revision: z.string().min(1).max(200).optional(),
});
const consumedSchema = z
  .array(referenceSchema)
  .max(16)
  .refine(
    (items) =>
      new Set(
        items.map((item) => JSON.stringify([item.providerId, item.resourceId])),
      ).size === items.length,
    "Duplicate consumed reference",
  );

/** Metadata-only synchronization. The caller must keep sending disabled until it settles. */
export async function syncWorkbenchDraftReferences(
  input: {
    request: PluginUiRequest;
    actionId: string;
    binding: NativeComposerDraftBinding;
    references: readonly ComposerContextReference[];
  },
  dependencies: {
    request(request: PluginUiRequest): Promise<PluginUiView>;
    current(binding: NativeComposerDraftBinding): boolean;
  },
): Promise<NativeComposerDraftBinding> {
  const binding = {
    ...input.binding,
    reference: { ...input.binding.reference },
  };
  const current = () =>
    dependencies.current({ ...binding, reference: { ...binding.reference } });
  if (
    input.request.projectId !== binding.projectId ||
    input.request.id !== binding.workbenchId ||
    !current()
  )
    throw new Error("Draft workspace changed before reference synchronization");
  const unique = new Map<string, z.infer<typeof referenceSchema>>();
  for (const value of input.references) {
    const reference = referenceSchema.parse({
      providerId: value.providerId,
      resourceId: value.resourceId,
      revision: value.revision,
    });
    const key = JSON.stringify([reference.providerId, reference.resourceId]);
    const previous = unique.get(key);
    if (previous && previous.revision !== reference.revision)
      throw new Error("Conflicting draft reference revisions");
    unique.set(key, reference);
  }
  if (unique.size > 16) throw new Error("Draft reference budget exceeded");
  const view = await dependencies.request({
    ...input.request,
    action: {
      id: input.actionId,
      value: JSON.stringify({
        canvasId: binding.workspaceKey,
        draftId: binding.draftId,
        revision: binding.revision,
        references: [...unique.values()],
      }),
    },
  });
  const drafts = view.conversationView?.composerDrafts?.filter(
    (item) => item.id === binding.draftId,
  );
  const draft = drafts?.[0];
  if (
    !current() ||
    view.conversationView?.workspaceKey !== binding.workspaceKey ||
    drafts?.length !== 1 ||
    !draft ||
    !Number.isSafeInteger(draft.revision) ||
    draft.revision < binding.revision ||
    draft.revision > binding.revision + 1
  )
    throw new Error("Draft workspace changed during reference synchronization");
  const reference = replyReferenceSchema.parse(draft.reference);
  // A provider can encode the new draft revision in its resource identity.
  if (reference.providerId !== binding.reference.providerId)
    throw new Error("Draft reference provider changed during synchronization");
  const consumedReferences = draft.consumedReferences
    ? consumedSchema.parse(draft.consumedReferences)
    : undefined;
  for (const consumed of consumedReferences ?? []) {
    const sent = unique.get(
      JSON.stringify([consumed.providerId, consumed.resourceId]),
    );
    if (!sent || sent.revision !== consumed.revision)
      throw new Error("Unexpected consumed draft reference");
  }
  const result = {
    ...binding,
    revision: draft.revision,
    reference: {
      providerId: reference.providerId,
      resourceId: reference.resourceId,
      title: reference.title,
      ...(reference.revision !== undefined
        ? { revision: reference.revision }
        : {}),
    },
  };
  delete result.consumedReferences;
  return { ...result, ...(consumedReferences ? { consumedReferences } : {}) };
}
