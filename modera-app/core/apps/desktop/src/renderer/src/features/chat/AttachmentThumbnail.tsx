import { useEffect, useState } from "react";
import type { Attachment } from "@modera/contracts";

export function AttachmentThumbnail({ file }: { file: Attachment }) {
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (!file.mimeType.startsWith("image/")) return;
    void window.modera.attachments
      .thumbnail(file.id)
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
