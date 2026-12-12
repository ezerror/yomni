import type { Attachment, ToolImage } from "@yomni/contracts";

/** Read the file from the admitted result metadata only. The transcript retains its managed reference. */
export async function toolResultImages(
  result: { images?: readonly ToolImage[]; attachments?: readonly Attachment[] } | undefined,
  read?: (id: string) => Promise<ToolImage>,
): Promise<readonly ToolImage[]> {
  const files = result?.attachments?.filter(file => file.mimeType === "image/png" || file.mimeType === "image/jpeg") ?? [];
  return [
    ...(result?.images ?? []),
    ...(read ? await Promise.all(files.map(file => read(file.id))) : []),
  ];
}
