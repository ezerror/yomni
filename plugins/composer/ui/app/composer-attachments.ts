import {
  COMPOSER_ATTACHMENT_DRAFT_TOPIC,
  type ComposerAttachmentDraft,
} from "@yomni/contracts/composer-attachments";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import type { ComposerDraftController } from "@yomni/plugin-sdk/composer-ui";
import { composerDraftKey } from "@yomni/plugin-sdk/composer-ui";

/** The source scope is supplied by the host, independently of the currently visible chat. */
export function mountComposerAttachments(controller: ComposerDraftController, platform: ApplicationPlatform): () => void {
  const { readComposerDraft, updateComposerDraft } = controller;
  return platform.window.onDelivery((delivery) => {
        if (
          delivery.topic !== COMPOSER_ATTACHMENT_DRAFT_TOPIC ||
          delivery.source !== "yomni.composer"
        )
          return;
        const value = delivery.payload as ComposerAttachmentDraft;
        let accepted = false;
        try {
          const key = composerDraftKey(
            value.projectId ?? "independent",
            value.sessionId || undefined,
          );
          const current = readComposerDraft(key);
          if ("removeAnnotationId" in value) {
            accepted = updateComposerDraft(key, {
              ...current,
              attachments: current.attachments.filter(
                (file) =>
                  file.browserAnnotation?.id !== value.removeAnnotationId &&
                  file.codeReviewAnnotation?.id !== value.removeAnnotationId,
              ),
            });
          } else if ("attachment" in value) {
            const attachment = value.attachment;
            const index = current.attachments.findIndex(
              (file) =>
                value.replaceAttachmentId
                  ? file.id === value.replaceAttachmentId &&
                    file.codeReviewAnnotation?.id === attachment.codeReviewAnnotation?.id
                  : file.id === attachment.id ||
                    (attachment.browserAnnotation &&
                      file.browserAnnotation?.id === attachment.browserAnnotation.id),
            );
            if (value.replaceAttachmentId && index < 0) return;
            accepted = updateComposerDraft(key, {
              ...current,
              attachments:
                index >= 0
                  ? current.attachments.map((file, position) =>
                      position === index ? attachment : file,
                    )
                  : [...current.attachments, attachment],
            });
          }
        } finally {
          void platform
            .window.respondDelivery(delivery.id, { accepted })
            .catch(() => {});
        }
      });
}
