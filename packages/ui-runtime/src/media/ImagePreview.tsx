import { useTranslation } from "react-i18next";
import "./media.css";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "@anypal/ui/icons";

/** The browser top layer makes the whole workbench inert, including plugin panes. */
export function ImagePreview({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("core");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className="chat-image-preview"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onClose={(event) => {
        // StrictMode reopens the dialog before cleanup's queued close event arrives.
        if (!event.currentTarget.open) onClose();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current.close();
      }}
    >
      <button
        type="button"
        autoFocus
        aria-label={t("attachments.closeImage")}
        onClick={() => dialog.current?.close()}
      >
        <X size={22} />
      </button>
      <img src={src} alt={alt} />
    </dialog>,
    document.body,
  );
}
