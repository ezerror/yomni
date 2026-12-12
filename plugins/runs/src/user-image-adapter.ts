import type {
  Attachment,
  ModelAdapter,
  ModelRequest,
  ToolImage,
} from "./domain";
import type {
  ChatMessage,
  UserImageInput,
  UserImageInputPlan,
  UserImageSelection,
} from "@yomni/contracts";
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
          return saved?.browserAnnotation?.context
            ? [saved.browserAnnotation.context]
            : [];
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
  const planUserImages: NonNullable<ModelAdapter["planUserImages"]> = (
    { messages, runId },
    history,
  ) => {
    const plan = planImages(messages, history);
    return reducedRun === runId ? { ...plan, selected: plan.protected } : plan;
  };
  return {
    planUserImages,
    async *stream(request: ModelRequest) {
      const enriched = attachments.resolve
        ? await withAnnotationContext(request, {
            resolve: attachments.resolve.bind(attachments),
          })
        : request;
      const plan =
        request.userImages ?? planUserImages(request, request.messages);
      let selected =
        reducedRun === request.runId ? plan.protected : plan.selected;
      const userImageCount = countUserImages(enriched.messages, selected);
      const canReduce =
        userImageCount > countUserImages(enriched.messages, plan.protected);
      for (;;) {
        const messages = await Promise.all(
          enriched.messages.map(async (message) => {
            const planned = selected.get(message.id);
            if (!planned || (message.role !== "user" && message.role !== "tool")) return message;
            const omitInline = !planned.includeInline && message.images?.length;
            if (!planned.attachmentIds.length)
              return omitInline ? { ...message, images: [] } : message;
            return {
              ...message,
              content: message.role === "tool" ? message.content : `${message.content}\n\n[The images are included directly in this message. Inspect them visually; do not use attachment_read or terminal OCR just to view them.]`,
              images: [
                ...(omitInline ? [] : (message.images ?? [])),
                ...(await Promise.all(planned.attachmentIds.map(image))),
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
            !userImageCount ||
            !(error instanceof ModelRequestFailedError) ||
            error.acceptance !== "rejected" ||
            (error.inputRejection !== "image-count" &&
              error.inputRejection !== "payload-size")
          )
            throw error;

          if (
            selected === plan.protected ||
            !canReduce ||
            (request.recovery && !request.recovery.tryConsume("transport"))
          )
            throw new ModelRequestFailedError(
              "rejected",
              MODEL_INPUT_MEDIA_LIMIT,
              {
                cause: error,
                inputRejection: error.inputRejection,
              },
            );

          // Keep the reduced history for later model calls in this run, including tool follow-ups.
          selected = plan.protected;
          reducedRun = request.runId;
        }
      }
    },
  };
}

function imageAttachmentIds(message: ChatMessage): readonly string[] {
  return [
    ...new Set(
      message.attachments
        ?.filter((file) => file.mimeType.startsWith("image/"))
        .map((file) => file.id),
    ),
  ];
}

function planImages(
  messages: readonly ChatMessage[],
  history: readonly ChatMessage[],
): UserImageInputPlan {
  const selected = new Map<string, UserImageSelection>();
  const protectedImages = new Map(selected);
  const users = messages.filter((message) => message.role === "user");
  const latest =
    users.filter((message) => !message.delegationReport).at(-1) ?? users.at(-1);
  const latestIds = latest ? imageAttachmentIds(latest) : [];
  const references = new Set(
    Array.from(
      latest?.content.matchAll(/attachment:([\w-]+)/g) ?? [],
      ([, id]) => id,
    ),
  );
  latestIds.forEach((id) => references.delete(id));
  for (const message of users.reverse()) {
    if (message === latest) continue;
    const ids = imageAttachmentIds(message);
    selected.set(message.id, { attachmentIds: ids, includeInline: true });
    protectedImages.set(message.id, {
      attachmentIds: ids.filter((id) => references.delete(id)),
      includeInline: false,
    });
  }
  // A surviving user reference can point to an image whose original message was compacted.
  const recovered: string[] = [];
  for (let index = history.length - 1; references.size && index >= 0; index--) {
    const message = history[index]!;
    if (message.role !== "user") continue;
    for (const id of imageAttachmentIds(message))
      if (references.delete(id)) recovered.push(id);
  }
  if (latest) {
    const current = {
      attachmentIds: [...latestIds, ...recovered],
      includeInline: true,
    };
    selected.set(latest.id, current);
    protectedImages.set(latest.id, current);
  }
  // Files chosen in tool questions arrive after the initiating user message.
  // Keep their structured tool result intact while supplying the actual pixels.
  const latestUser = latest ? messages.indexOf(latest) : -1;
  for (const [index, message] of messages.entries()) {
    if (message.role !== "tool") continue;
    const ids = message.attachments?.filter(file =>
      file.mimeType === "image/png" || file.mimeType === "image/jpeg",
    ).map(file => file.id);
    if (!ids?.length) continue;
    selected.set(message.id, {attachmentIds: ids, includeInline: true});
    protectedImages.set(message.id, {
      attachmentIds: index > latestUser ? ids : ids.filter(id => references.has(id)),
      includeInline: true,
    });
  }
  return { selected, protected: protectedImages };
}

function countUserImages(
  messages: readonly ChatMessage[],
  input: UserImageInput,
): number {
  return messages.reduce((total, message) => {
    const selection = input.get(message.id);
    return selection
      ? total +
          selection.attachmentIds.length +
          (selection.includeInline ? (message.images?.length ?? 0) : 0)
      : total;
  }, 0);
}
