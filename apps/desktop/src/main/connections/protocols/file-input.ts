import { stageRemoteAttachment } from "./remote-attachments";
import { physicalPath } from "@anypal/plugin-sdk/workspace-path";
import type { ModelRequest } from "@anypal/contracts";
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
        await stageRemoteAttachment(value.path, request),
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
