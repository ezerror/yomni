import { useSyncExternalStore } from "react";
import type { Attachment } from "@yomni/contracts";
import {
  composerDraftKey,
  useComposerDrafts,
} from "@yomni/plugin-sdk/composer-ui";
import { usePluginUi } from "@yomni/ui-runtime";

const empty: readonly Attachment[] = [];

export function useReviewAnnotations(scope?: string) {
  const controller = useComposerDrafts(usePluginUi().accountKey);
  let key: string | undefined;
  try {
    const [projectId, sessionId] = JSON.parse(scope ?? "[]");
    if (typeof sessionId === "string" && sessionId)
      key = composerDraftKey(projectId ?? "independent", sessionId);
  } catch {
    // An unscoped review can display diffs without a conversation draft.
  }
  const files = useSyncExternalStore(
    (listener) =>
      key ? controller.subscribeComposerDraft(key, listener) : () => {},
    () => {
      const items =
        key && controller.ready
          ? controller.readComposerDraft(key).attachments
          : empty;
      return items.length ? items : empty;
    },
    () => empty,
  );
  return { ready: !!key && controller.ready, files };
}
