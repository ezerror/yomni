import { useEffect } from "react";
import {
  composerDraftKey,
  readComposerDraft,
  updateComposerDraft,
} from "./composer-draft-store";

/** The source scope is supplied by the host, independently of the currently visible chat. */
export function useBrowserAnnotations(): void {
  useEffect(
    () =>
      window.modera.composer.onBrowserAnnotation((value) => {
        let accepted = false;
        try {
          const key = composerDraftKey(
            value.projectId,
            value.sessionId || undefined,
          );
          const current = readComposerDraft(key);
          if (
            current.attachments.some((file) => file.id === value.attachment.id)
          )
            accepted = true;
          else if (current.attachments.length < 8) {
            accepted = updateComposerDraft(key, {
              input: [current.input, value.text].filter(Boolean).join("\n\n"),
              attachments: [...current.attachments, value.attachment],
            });
          }
        } finally {
          void window.modera.composer
            .completeBrowserAnnotation(value.requestId, accepted)
            .catch(() => {});
        }
      }),
    [],
  );
}
