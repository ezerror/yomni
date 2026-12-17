import type { SessionId } from "@yomni/contracts";
import { getComposerDraftController } from "@yomni/plugin-sdk/composer-ui";

/** A deletion event can unmount the last editor before the service replies.
 * Look up the account owner per item, even inside a single sidebar batch. */
export async function deleteWithDraft(
  account: string,
  scope: string,
  id: SessionId,
  remove: () => Promise<unknown>,
  diagnose: (operation: string, cause: unknown) => void,
): Promise<void> {
  const owner = getComposerDraftController(account);
  const release = owner?.retain();
  try {
    await remove();
    try {
      (getComposerDraftController(account) ?? owner)?.removeComposerDraft(scope, id);
    } catch (cause) {
      // The conversation is already gone. Retrying deletion cannot fix storage.
      diagnose("conversation.delete.draft", cause);
    }
  } finally {
    release?.();
  }
}
