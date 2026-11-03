import "./media.css";
import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { attachmentImage } from "./attachment-images";
import { useEffect, useRef, useState } from "react";
import { X } from "@anypal/ui/icons";
import type { Attachment } from "@anypal/contracts";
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
  const services = useApplicationServices();
  const [source, setSource] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    const element = dialog.current;
    element?.showModal();
    let active = true;
    setSource(null);
    void attachmentImage(file.id, "preview", services.attachments)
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
      ) : null}
    </dialog>
  );
}
