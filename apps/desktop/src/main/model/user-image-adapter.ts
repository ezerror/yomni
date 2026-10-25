import type {
  Attachment,
  ModelAdapter,
  ModelRequest,
  ToolImage,
} from "@anypal/contracts";
import type { RunAttachmentPort } from "../services/run-attachment-port";

/** Read only host-persisted metadata; renderer attachment objects are not authoritative. */
export async function withBrowserAnnotationContext(
  request: ModelRequest,
  attachments: Pick<RunAttachmentPort, "resolve">,
): Promise<ModelRequest> {
  const ids = [
    ...new Set(
      request.messages.flatMap((message) =>
        message.role === "user"
          ? (message.attachments?.map((file) => file.id) ?? [])
          : [],
      ),
    ),
  ];
  if (!ids.length) return request;
  const persisted = new Map<string, Attachment>();
  // Attachment batches are limited to eight; history may span many batches.
  for (let index = 0; index < ids.length; index += 8)
    for (const file of await attachments.resolve(ids.slice(index, index + 8)))
      persisted.set(file.id, file);
  return {
    ...request,
    messages: request.messages.map((message) => {
      if (message.role !== "user") return message;
      const context =
        message.attachments?.flatMap((file) => {
          const annotation = persisted.get(file.id)?.browserAnnotation;
          return annotation?.context ? [annotation.context] : [];
        }) ?? [];
      return context.length
        ? {
            ...message,
            content: [message.content, ...context].filter(Boolean).join("\n\n"),
          }
        : message;
    }),
  };
}

/** Resolve host-managed user attachments only for the transient model request. */
export function withUserImages(
  adapter: ModelAdapter,
  attachments: Pick<RunAttachmentPort, "image"> &
    Partial<Pick<RunAttachmentPort, "resolve">>,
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
      const enriched = attachments.resolve
        ? await withBrowserAnnotationContext(request, {
            resolve: attachments.resolve.bind(attachments),
          })
        : request;
      const messages = await Promise.all(
        enriched.messages.map(async (message) => {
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
