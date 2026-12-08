import { useCallback } from "react";
import type { Attachment } from "@yomni/contracts";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { LoadedImagePreview } from "./ImagePreview";

export function AttachmentImagePreview({
  file,
  onClose,
}: {
  file: Attachment | null;
  onClose: () => void;
}) {
  const { attachments } = useApplicationServices();
  const id = file?.id;
  const load = useCallback(
    async (signal: AbortSignal) => {
      const { bytes, mimeType } = await attachments
        .withScope({ signal })
        .bytes(id!);
      return new Blob([new Uint8Array(bytes)], { type: mimeType });
    },
    [attachments, id],
  );
  if (!file) return null;
  return (
    <LoadedImagePreview
      key={file.id}
      load={load}
      alt={file.name}
      fileName={file.name}
      onClose={onClose}
    />
  );
}
