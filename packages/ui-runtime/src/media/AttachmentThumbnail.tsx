import "./media.css";
import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { attachmentImage } from "./attachment-images";
import { useEffect, useState } from "react";
import type { Attachment } from "@anypal/contracts";

export function AttachmentThumbnail({ file }: { file: Attachment }) {
  const services = useApplicationServices();
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (!file.mimeType.startsWith("image/")) return;
    void attachmentImage(file.id, "thumbnail", services.attachments)
      .then((value) => {
        if (active) setSource(value);
      })
      .catch(() => {
        /* The filename remains available when a preview cannot be decoded. */
      });
    return () => {
      active = false;
    };
  }, [file.id, file.mimeType]);
  return source ? (
    <img src={source} alt={file.name} className="attachment-thumbnail" />
  ) : null;
}
