import { flushSync } from "react-dom";
import {
  COMPOSER_DRAFT_EDIT_TOPIC,
  COMPOSER_DRAFTS_OWNER,
  type ComposerDraftEditResult,
  type ScopedComposerDraftEdit,
} from "@yomni/contracts/composer-drafts";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import {
  composerDraftKey,
  type ComposerDraftController,
} from "@yomni/plugin-sdk/composer-ui";

export function mountComposerDraftEdits(
  controller: ComposerDraftController,
  platform: ApplicationPlatform,
): () => void {
  async function apply(
    edit: ScopedComposerDraftEdit,
  ): Promise<ComposerDraftEditResult | undefined> {
    const projectId = edit.projectId ?? "independent";
    const key = composerDraftKey(projectId, edit.sessionId);
    const draft = controller.readComposerDraft(key);
    const revision = controller.composerDraftRevision(key);

    if ("reference" in edit) {
      const references = draft.references ?? [];
      if (
        references.some(
          (reference) =>
            reference.providerId === edit.reference.providerId &&
            reference.resourceId === edit.reference.resourceId &&
            reference.revision === edit.reference.revision,
        )
      )
        return { status: "staged" };
      return controller.updateComposerDraft(
        key,
        {
          references: [...references, edit.reference],
        },
        revision,
      )
        ? { status: "staged" }
        : undefined;
    }

    const empty =
      !draft.input.trim() &&
      !draft.attachments.length &&
      !draft.references?.length &&
      !draft.skill;
    const appended = empty ? (edit.textWhenEmpty ?? edit.text) : edit.text;
    const input = [draft.input, appended]
      .filter((value) => value.trim())
      .join("\n\n");
    let accepted = false;
    // The mounted send handler reads the React draft committed by this edit.
    flushSync(() => {
      accepted = controller.updateComposerDraft(key, { input }, revision);
    });
    if (!accepted) return;
    const latest = controller.readComposerDraft(key);
    if (
      edit.submitIfEmpty &&
      empty &&
      edit.sessionId &&
      controller.composerDraftRevision(key) === revision &&
      latest.input === input &&
      !latest.attachments.length &&
      !latest.references?.length &&
      !latest.skill
    ) {
      try {
        await controller.requestComposerSubmit(projectId, edit.sessionId);
        return { status: "submitted" };
      } catch {
        // The native composer keeps the draft and displays its own submission error.
      }
    }
    return { status: "staged" };
  }

  return platform.window.onDelivery((delivery) => {
    if (
      delivery.topic !== COMPOSER_DRAFT_EDIT_TOPIC ||
      delivery.source !== COMPOSER_DRAFTS_OWNER
    )
      return;
    void apply(delivery.payload as ScopedComposerDraftEdit)
      .catch(() => undefined)
      .then((result) =>
        platform.window.respondDelivery(
          delivery.id,
          result ?? { accepted: false },
        ),
      )
      .catch(() => {});
  });
}
