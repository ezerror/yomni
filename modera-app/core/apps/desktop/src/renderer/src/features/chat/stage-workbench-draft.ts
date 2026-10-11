import type {
  ComposerConsumedReference,
  PluginUiRequest,
  PluginUiView,
} from "@modera/contracts";
import type { ComposerDraft } from "../../app/composer-draft-store";

/** Metadata staging never branches a conversation or starts an execution. */
export async function stageWorkbenchDraft(
  input: {
    request: PluginUiRequest;
    workspaceKey: string;
    actionId: string;
    draftId: string;
    source: { sessionId: string; messageId: string };
    references?: readonly ComposerConsumedReference[];
    draft: ComposerDraft;
  },
  dependencies: {
    request(request: PluginUiRequest): Promise<PluginUiView>;
    current(): boolean;
    persist(draftId: string, draft: ComposerDraft): boolean;
  },
): Promise<void> {
  if (!dependencies.current())
    throw new Error("Draft workspace changed before staging");
  const references = input.references?.map((reference) => ({ ...reference }));
  if (
    references &&
    (references.length > 16 ||
      references.some(
        (reference) =>
          !reference.providerId || !reference.resourceId || !reference.revision,
      ) ||
      new Set(
        references.map((reference) =>
          JSON.stringify([reference.providerId, reference.resourceId]),
        ),
      ).size !== references.length)
  )
    throw new Error("Invalid follow-up references");
  const view = await dependencies.request({
    ...input.request,
    action: {
      id: input.actionId,
      value: JSON.stringify({
        canvasId: input.workspaceKey,
        draftId: input.draftId,
        sources: [input.source],
        ...(references?.length ? { references } : {}),
      }),
    },
  });
  const drafts = view.conversationView?.composerDrafts?.filter(
    (draft) => draft.id === input.draftId,
  );
  if (
    !dependencies.current() ||
    view.conversationView?.workspaceKey !== input.workspaceKey ||
    drafts?.length !== 1 ||
    drafts[0]?.revision !== (references?.length ? 1 : 0)
  )
    throw new Error("Draft workspace changed while staging");
  if (references?.length) {
    const consumed = drafts[0]!.consumedReferences ?? [];
    if (
      consumed.length !== references.length ||
      references.some(
        (reference) =>
          !consumed.some(
            (source) =>
              source.providerId === reference.providerId &&
              source.resourceId === reference.resourceId &&
              source.revision === reference.revision,
          ),
      )
    )
      throw new Error("Follow-up references were not captured");
  }
  if (!dependencies.persist(input.draftId, input.draft))
    throw new Error(
      "Draft input could not be saved; do not send automatically",
    );
}
