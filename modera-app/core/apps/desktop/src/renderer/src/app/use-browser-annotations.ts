import { useEffect } from "react";
import type { BrowserAnnotationDraft } from "@modera/contracts";
import {
  composerDraftKey,
  readComposerDraft,
  updateComposerDraft,
} from "./composer-draft-store";

/** The source scope is supplied by the host, independently of the currently visible chat. */
export function useBrowserAnnotations(): void {
  useEffect(
    () =>
      window.modera.composer.onBrowserAnnotation(
        (value: BrowserAnnotationDraft) => {
          let accepted = false;
          try {
            const key = composerDraftKey(
              value.projectId,
              value.sessionId || undefined,
            );
            const current = readComposerDraft(key);
            if (value.removeId) {
              accepted = updateComposerDraft(key, {
                ...current,
                attachments: current.attachments.filter(
                  (file) => file.browserAnnotation?.id !== value.removeId,
                ),
              });
            } else if (value.attachment) {
              const attachment = value.attachment;
              const index = current.attachments.findIndex(
                (file) =>
                  file.id === attachment.id ||
                  (attachment.browserAnnotation &&
                    file.browserAnnotation?.id ===
                      attachment.browserAnnotation.id),
              );
              if (index >= 0 || current.attachments.length < 8)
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
            void window.modera.composer
              .completeBrowserAnnotation(value.requestId, accepted)
              .catch(() => {});
          }
        },
      ),
    [],
  );
}
