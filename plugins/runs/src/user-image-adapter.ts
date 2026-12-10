import type {
  Attachment,
  ModelAdapter,
  ModelRequest,
  ToolImage,
} from "./domain";
import type { RunAttachmentPort } from "./run-attachment-port";
import { formatCodeReviewAnnotation } from "@yomni/contracts/attachments";
import {
  MODEL_INPUT_MEDIA_LIMIT,
  ModelRequestFailedError,
} from "@yomni/contracts";

/** Read only host-persisted metadata; renderer attachment objects are not authoritative. */
export async function withAnnotationContext(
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
          const saved = persisted.get(file.id);
          if (saved?.codeReviewAnnotation)
            return [formatCodeReviewAnnotation(saved.codeReviewAnnotation)];
          return saved?.browserAnnotation?.context ? [saved.browserAnnotation.context] : [];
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
  let reducedRun: ModelRequest["runId"] | undefined;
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
        ? await withAnnotationContext(request, {
            resolve: attachments.resolve.bind(attachments),
          })
        : request;
      const latest = request.messages
        .filter((message) => message.role === "user")
        .at(-1);
      const latestIndex = latest ? request.messages.lastIndexOf(latest) : -1;
      const references = new Set(
        Array.from(latest?.content.matchAll(/attachment:([\w-]+)/g) ?? [], ([, id]) => id),
      );
      for (const file of latest?.attachments ?? []) references.delete(file.id);

      // Keep the most recent occurrence of each explicitly referenced older attachment.
      const inputs = [...enriched.messages].reverse().map((message, offset) => {
        const index = enriched.messages.length - 1 - offset;
        const ids =
          message.role === "user"
            ? (message.attachments
                ?.filter((file) => file.mimeType.startsWith("image/"))
                .map((file) => file.id) ?? [])
            : [];
        const historical = message.role === "user" && index < latestIndex;
        const retained = historical ? ids.filter((id) => references.delete(id)) : ids;
        return { message, ids, retained, historical };
      });
      inputs.reverse();
      const hasHistoricalImages = inputs.some(
        ({ message, ids, retained, historical }) =>
          historical && (ids.length > retained.length || message.images?.length),
      );
      const hasUserImages = inputs.some(
        ({ message, ids }) =>
          message.role === "user" && (ids.length || message.images?.length),
      );

      let reduced = reducedRun === request.runId;
      for (;;) {
        const messages = await Promise.all(
          inputs.map(async ({ message, ids, retained, historical }) => {
            const selected = reduced ? retained : ids;
            const omitInline = reduced && historical && message.images?.length;
            if (!selected.length)
              return omitInline ? { ...message, images: [] } : message;
            return {
              ...message,
              content: `${message.content}\n\n[The images are included directly in this message. Inspect them visually; do not use attachment_read or terminal OCR just to view them.]`,
              images: [
                ...(omitInline ? [] : (message.images ?? [])),
                ...(await Promise.all(selected.map(image))),
              ],
            };
          }),
        );
        let emitted = false;
        try {
          for await (const event of adapter.stream({ ...request, messages })) {
            emitted = true;
            yield event;
          }
          return;
        } catch (error) {
          request.signal.throwIfAborted();
          if (
            emitted ||
            !hasUserImages ||
            !(error instanceof ModelRequestFailedError) ||
            error.acceptance !== "rejected" ||
            (error.inputRejection !== "image-count" &&
              error.inputRejection !== "payload-size")
          )
            throw error;

          if (
            reduced ||
            !hasHistoricalImages ||
            (request.recovery && !request.recovery.tryConsume("transport"))
          )
            throw new ModelRequestFailedError("rejected", MODEL_INPUT_MEDIA_LIMIT, {
              cause: error,
              inputRejection: error.inputRejection,
            });

          // Keep the reduced history for later model calls in this run, including tool follow-ups.
          reduced = true;
          reducedRun = request.runId;
        }
      }
    },
  };
}
