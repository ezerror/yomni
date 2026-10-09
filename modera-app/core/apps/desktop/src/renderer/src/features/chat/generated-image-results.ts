import type { ChatMessage, ToolCall } from "@modera/contracts";
export const isImageGenerationCall = (call: ToolCall) => ["image_generate", "cli.imageGeneration"].includes(call.name);
export function generatedImageResult(message?: ChatMessage) {
  if (!message || message.outcome === "failed" || !message.images?.length) return undefined;
  try {
    const value = JSON.parse(message.content);
    if (value?.kind === "generated-image" && typeof value.path === "string" && /^generated-images\/[0-9a-f-]{36}\/image\.(png|jpg)$/.test(value.path)) return { path: value.path as string, images: message.images };
  } catch { /* Not a generated image result. */ }
  return undefined;
}
