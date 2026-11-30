import { stageRemoteAttachment } from "./local-attachments";
import { physicalPath } from "@yomni/plugin-sdk/workspace-path";
import type { ChatMessage, ModelRequest } from "@yomni/contracts";
import type { RuntimePorts, ThreadBinding } from "../adapter";

const fileTypes = new Set([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "application/json",
]);
export async function fileInput(
  request: ModelRequest,
  ports: RuntimePorts,
  binding?: ThreadBinding,
  stageRequest = request,
) {
  const index = binding
    ? request.messages.findIndex(
        (message) => message.id === binding.lastMessageId,
      )
    : -1;
  const attachments = request.messages
    .slice(index + 1)
    .flatMap((message) => message.attachments ?? [])
    .filter((file) => !["image/png", "image/jpeg"].includes(file.mimeType));
  if (!attachments.length) return [];
  if (!ports.file) throw new Error("CLI file forwarding is unavailable");
  if (attachments.some((file) => !fileTypes.has(file.mimeType)))
    throw new Error("CLI accepts PDF, TXT, Markdown and JSON files only");
  return Promise.all(
    attachments.map(async (file) => {
      const value = await ports.file!(file.id);
      const path = physicalPath(
        await stageRemoteAttachment(value.path, stageRequest),
      )!;
      return { ...value, path };
    }),
  );
}
export function fileReferences(
  files: readonly { name: string; path: string }[],
) {
  if (!files.length) return "";
  return (
    "\n\n附件（请按需读取文件）：\n" +
    files.map((file) => `${JSON.stringify(file.name)}: ${file.path}`).join("\n")
  );
}

/** Current attachments are explicit input. Older attachments may no longer be readable by this engine. */
export async function harnessAttachments(
  request: ModelRequest,
  messages: readonly ChatMessage[],
  ports: RuntimePorts,
  maxImages = Infinity,
) {
  const latest = request.messages.at(-1);
  const images: { path?: string; data: string; mimeType: string }[] = [];
  const files: { name: string; path: string }[] = [];
  let omitted = false;
  if (maxImages < 0)
    throw new Error("IMAGE_REFERENCE_LIMIT: choose at most 8 images");
  for (const message of [...messages].reverse()) {
    const historical = latest?.role !== "user" || message.id !== latest.id;
    const imageRoom = () => {
      if (images.length < maxImages) return true;
      if (!historical)
        throw new Error("IMAGE_REFERENCE_LIMIT: choose at most 8 images");
      omitted = true;
      return false;
    };
    for (const image of [...(message.images ?? [])].reverse()) {
      if (imageRoom()) images.unshift(image);
    }
    for (const attachment of [...(message.attachments ?? [])].reverse()) {
      try {
        if (["image/png", "image/jpeg"].includes(attachment.mimeType)) {
          if (!imageRoom()) continue;
          if (!ports.image)
            throw new Error("CLI attachment forwarding is unavailable");
          images.unshift(await ports.image(attachment.id));
        } else {
          const scoped = {
            ...request,
            messages: [{ ...message, attachments: [attachment] }],
          };
          files.unshift(...(await fileInput(scoped, ports, undefined, request)));
        }
      } catch (error) {
        request.signal.throwIfAborted();
        if (!historical) throw error;
        omitted = true;
      }
    }
  }
  const references =
    (omitted
      ? "\nSome older attachments are available by name only in the conversation history."
      : "") + fileReferences(files);
  return { images, references };
}
