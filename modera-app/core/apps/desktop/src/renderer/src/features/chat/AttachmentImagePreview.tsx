import { useEffect, useRef, useState } from "react";
import { X } from "@modera/ui/icons";
import type { Attachment } from "@modera/contracts";
import { useTranslation } from "react-i18next";

export function AttachmentImagePreview({
  file,
  onClose,
}: {
  file: Attachment | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("core");
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    const element = dialog.current;
    element?.showModal();
    let active = true;
    setSource(null);
    void window.modera.attachments
      .preview(file.id)
      .then((value) => {
        if (active) setSource(value);
      })
      .catch(() => {
        if (active) setSource(null);
      });
    return () => {
      active = false;
      element?.close();
    };
  }, [file]);

  return (
    <dialog
      ref={dialog}
      className="attachment-image-preview"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current.close();
      }}
    >
      <button
        type="button"
        className="attachment-preview-close"
        aria-label={t("attachments.closeImage")}
        onClick={() => dialog.current?.close()}
      >
        <X size={18} />
      </button>
      {source ? (
        <img src={source} alt={file?.name ?? ""} />
      ) : (
        <span role="status">{file ? t("attachments.openingImage") : ""}</span>
      )}
    </dialog>
  );
}
