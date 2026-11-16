import { Checkbox } from "@yomni/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";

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
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [forgetDerivedData, setForgetDerivedData] = useState(false);
  const remove = () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    void onConfirm(forgetDerivedData)
      .then(onClose)
      .catch((cause: unknown) => {
        setError(t("conversations.batchFailed", { count: 1 }));
        locked.current = false;
        setBusy(false);
      });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !locked.current) onClose();
      }}
      className="dialog conversation-dialog"
      title={t("conversations.delete")}
      footer={
        <>
          <Button autoFocus disabled={busy} onClick={onClose}>
            {t("conversations.cancel")}
          </Button>
          <Button loading={busy} disabled={busy} onClick={remove}>
            {t(busy ? "conversations.saving" : "conversations.delete")}
          </Button>
        </>
      }
    >
      <p>{t("conversations.deleteManyConfirm", { count })}</p>
      <div className="conversation-cleanup-choice">
        <Checkbox
          checked={forgetDerivedData}
          disabled={busy}
          onCheckedChange={setForgetDerivedData}
          label={t("conversations.forgetDerivedData")}
        />
        <span>{t("conversations.forgetDerivedData")}</span>
      </div>
      <p>{t("conversations.cleanupPendingNote")}</p>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
    </Dialog>
  );
}
