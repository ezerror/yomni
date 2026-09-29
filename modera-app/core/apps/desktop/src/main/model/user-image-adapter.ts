import type { ModelAdapter, ModelRequest, ToolImage } from "@modera/contracts";
import type { RunAttachmentPort } from "../services/run-attachment-port";

/** Resolve host-managed user attachments only for the transient model request. */
export function withUserImages(
  adapter: ModelAdapter,
  attachments: Pick<RunAttachmentPort, "image">,
): ModelAdapter {
  const cache = new Map<string, Promise<ToolImage>>();
  const image = (id: string): Promise<ToolImage> => {
    let pending = cache.get(id);
    if (!pending) {
      pending = attachments.image(id);
      cache.set(id, pending);
    }
    return pending;
  };
  return {
    async *stream(request: ModelRequest) {
      const messages = await Promise.all(
        request.messages.map(async (message) => {
          if (message.role !== "user") return message;
          const ids =
            message.attachments
              ?.filter((file) => file.mimeType.startsWith("image/"))
              .map((file) => file.id) ?? [];
          return ids.length
            ? {
                ...message,
                content: `${message.content}\n\n[The images are included directly in this message. Inspect them visually; do not use attachment_read or terminal OCR just to view them.]`,
                images: [
                  ...(message.images ?? []),
                  ...(await Promise.all(ids.map(image))),
                ],
              }
            : message;
        }),
      );
      yield* adapter.stream({ ...request, messages });
    },
  };
}
