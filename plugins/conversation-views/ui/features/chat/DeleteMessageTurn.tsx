import { applicationServices } from "@anypal/plugin-sdk/application-clients";
import { domainProjectId } from "../../app/project-scope";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "@anypal/ui/icons";
import { unwrapHostResult, type SessionId } from "@anypal/contracts";
import { messageDeletionErrorKey } from "./message-deletion-error";

export interface MessageDeletionContext {
  sessionId: SessionId;
  projectId: string;
  refresh: () => Promise<void>;
  disabled: boolean;
}

export function DeleteMessageTurn({
  messageId,
  context,
}: {
  messageId: string;
  context: MessageDeletionContext;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [preview, setPreview] = useState<{
    revision: string;
    messageIds: string[];
    includesRecovery: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const execute = async (commit: boolean) => {
    if (busyRef.current || context.disabled) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (commit && preview) {
        try {
          await applicationServices().conversations.deleteMessageTurn(
            context.sessionId,
            domainProjectId(context.projectId),
            messageId,
            preview.revision,
          );
        } finally {
          setPreview(null);
          await context.refresh();
        }
      } else
        setPreview(
          await applicationServices().conversations.previewMessageDeletion(
            context.sessionId,
            domainProjectId(context.projectId),
            messageId,
          ),
        );
    } catch (cause) {
      setError(messageDeletionErrorKey(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="message-delete">
      <button
        type="button"
        disabled={busy || context.disabled}
        onClick={() => void execute(false)}
      >
        <Trash2 size={15} />
        {t("conversation.deleteTurn")}
      </button>
      {preview && (
        <div role="group" aria-label={t("conversation.deleteTurnConfirm")}>
          <p>
            {t("conversation.deleteTurnWarning", {
              count: preview.messageIds.length,
            })}
          </p>
          {preview.includesRecovery && (
            <p>{t("conversation.deleteRecoveryWarning")}</p>
          )}
          <button
            type="button"
            disabled={busy || context.disabled}
            onClick={() => void execute(true)}
          >
            {t("conversation.confirmDeleteTurn")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setPreview(null)}
          >
            {t("queue.cancel")}
          </button>
        </div>
      )}
      {error && <p role="alert">{t(error)}</p>}
    </div>
  );
}
