import { readFile } from "node:fs/promises";
import type { ModelAdapter, ModelRequest, ToolImage } from "@modera/contracts";
import type { AttachmentService } from "../extensions/attachment-service";

/** Resolve host-managed user attachments only for the transient model request. */
export function withUserImages(adapter: ModelAdapter, attachments: AttachmentService): ModelAdapter {
  const cache = new Map<string, Promise<ToolImage>>();
  const image = (id: string): Promise<ToolImage> => {
    let pending = cache.get(id);
    if (!pending) {
      pending = (async () => {
        const file = await attachments.get(id);
        if (file.mimeType !== "image/png" && file.mimeType !== "image/jpeg")
          throw new Error("仅支持直接发送 PNG/JPEG 图片；请转换图片格式后重试");
        return { mimeType: file.mimeType, data: (await readFile(file.path)).toString("base64") };
      })();
      cache.set(id, pending);
    }
    return pending;
  };
  return {
    async *stream(request: ModelRequest) {
      const messages = await Promise.all(request.messages.map(async message => {
        if (message.role !== "user") return message;
        const ids = message.attachments?.filter(file => file.mimeType.startsWith("image/")).map(file => file.id) ?? [];
        return ids.length ? {
          ...message,
          content: `${message.content}\n\n[The images are included directly in this message. Inspect them visually; do not use attachment_read or terminal OCR just to view them.]`,
          images: [...(message.images ?? []), ...(await Promise.all(ids.map(image)))],
        } : message;
      }));
      yield* adapter.stream({ ...request, messages });
    },
  };
}
