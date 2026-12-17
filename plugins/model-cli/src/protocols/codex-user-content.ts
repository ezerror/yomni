import type { ToolImage } from "@yomni/contracts";

// Local paths and remote URLs in an imported rollout are evidence that an
// image existed, never instructions to open or download a file.
function imageParts(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const parts: string[] = [];
  for (const part of content) {
    const source = part?.type === "local_image" || part?.type === "localImage"
      ? part.path : part?.type === "image" || part?.type === "input_image"
        ? part.image_url ?? part.url : undefined;
    if (typeof source === "string" && source.trim()) parts.push(source);
  }
  return parts;
}

export const imageLabels = (count: number) =>
  Array.from({ length: count }, (_, i) => `[Image #${i + 1}]`).join(" ");

/** Search and preview use the same numbered notation as native Codex. */
export function codexImageLabel(content: unknown) {
  return imageLabels(imageParts(content).length) || undefined;
}

export function codexUserMedia(content: unknown, capture: boolean) {
  const parts = imageParts(content);
  const images: (ToolImage & { ordinal: number })[] = [];
  if (capture) for (const [index, ref] of parts.entries()) {
    const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(ref);
    if (match) images.push({
      ordinal: index + 1,
      mimeType: match[1]!.toLowerCase() === "png" ? "image/png" : "image/jpeg",
      data: match[2]!,
    });
  }
  return { label: images.length === parts.length ? "" : imageLabels(parts.length), images };
}
