import type { ModelRequest } from "@modera/contracts";
import type { RuntimePorts, ThreadBinding } from "../adapter";

/** Attachment IDs are resolved by the trusted host; renderer paths are never accepted. */
export async function imageInput(
  request: ModelRequest,
  ports: RuntimePorts,
  binding?: ThreadBinding,
) {
  const index = binding
    ? request.messages.findIndex(
        (message) => message.id === binding.lastMessageId,
      )
    : -1;
  const attachments = request.messages
    .slice(index + 1)
    .flatMap((message) => message.attachments ?? []);
  if (!attachments.length) return [];
  if (!ports.image) throw new Error("CLI attachment forwarding is unavailable");
  if (
    attachments.some(
      (file) => !["image/png", "image/jpeg"].includes(file.mimeType),
    )
  )
    throw new Error("This CLI currently accepts PNG/JPEG attachments only");
  return Promise.all(attachments.map((file) => ports.image!(file.id)));
}
