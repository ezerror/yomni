import type { ChatMessage } from "@modera/contracts";
import { displayMessageContent } from "../../../../shared/conversation-identity";

/** Export visible message content only; do not disclose internal reasoning or paths. */
export function messageMarkdown(message: ChatMessage): string {
  const attachments = message.attachments ?? [];
  const content = displayMessageContent(message);
  if (!attachments.length) return content;
  const names = attachments.map(
    (file) =>
      `- ${file.name.replace(/[\\`*_{}\[\]<>#|]/g, "\\$&").replace(/[\r\n]+/g, " ")} (${file.size} bytes)`,
  );
  return `${content}${content ? "\n\n" : ""}---\n\nAttachments (files not included):\n\n${names.join("\n")}\n`;
}

export function downloadMessage(message: ChatMessage): void {
  const url = URL.createObjectURL(
    new Blob([messageMarkdown(message)], {
      type: "text/markdown;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `message-${message.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80)}.md`;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Let Chromium consume the URL before releasing its backing data.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}
