import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export function ConversationDeleteDialog({
  count,
  onClose,
  onConfirm,
}: {
  readonly count: number;
  readonly onClose: () => void;
  readonly onConfirm: (forgetDerivedData: boolean) => Promise<void>;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const dialog = useRef<HTMLDialogElement>(null);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [forgetDerivedData, setForgetDerivedData] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="dialog conversation-dialog"
      aria-labelledby="delete-conversations-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!locked.current) onClose();
      }}
    >
      <h2 id="delete-conversations-title">{t("conversations.delete")}</h2>
      <p>{t("conversations.deleteManyConfirm", { count })}</p>
      <label className="conversation-cleanup-choice">
        <input type="checkbox" checked={forgetDerivedData} disabled={busy} onChange={event => setForgetDerivedData(event.target.checked)} />
        {t("conversations.forgetDerivedData")}
      </label>
      <p>{t("conversations.cleanupPendingNote")}</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button autoFocus type="button" disabled={busy} onClick={onClose}>
          {t("conversations.cancel")}
        </button>
        <button
          type="button"
          className="danger"
          disabled={busy}
          onClick={() => {
            if (locked.current) return;
            locked.current = true;
            setBusy(true);
            void onConfirm(forgetDerivedData)
              .then(onClose)
              .catch((cause: unknown) => {
                setError(String(cause));
                locked.current = false;
                setBusy(false);
              });
          }}
        >
          {t(busy ? "conversations.saving" : "conversations.delete")}
        </button>
      </footer>
    </dialog>
  );
}
