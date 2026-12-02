import type { ChatMessage } from "./session";

const pageLength = 64 * 1024;
const previewThreshold = 512 * 1024;
const previewLength = 4096;

export interface ToolOutputPage {
  readonly text: string;
  readonly nextOffset: number | null;
}

function characterBoundary(text: string, offset: number): number {
  const char = text.charCodeAt(offset);
  const previous = text.charCodeAt(offset - 1);
  return char >= 0xdc00 && char <= 0xdfff &&
    previous >= 0xd800 && previous <= 0xdbff ? offset - 1 : offset;
}

/** Compact transport for a tool result whose full text is available in the conversation. */
export function toolOutputPreview(
  content: string,
): Pick<ChatMessage, "content" | "toolOutputLength"> {
  if (content.length <= previewThreshold) return { content };
  return {
    content: content.slice(0, characterBoundary(content, previewLength)),
    toolOutputLength: content.length,
  };
}

/** Offsets use UTF-16 units and pages never separate a surrogate pair. */
export function sliceToolOutputPage(
  content: string,
  offset: number,
): ToolOutputPage | null {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > content.length ||
    characterBoundary(content, offset) !== offset) return null;
  const end = characterBoundary(content, Math.min(offset + pageLength, content.length));
  return { text: content.slice(offset, end), nextOffset: end < content.length ? end : null };
}
