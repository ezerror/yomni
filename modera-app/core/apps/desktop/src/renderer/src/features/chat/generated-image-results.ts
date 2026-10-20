import type {
  ChatMessage,
  ToolCall,
  RunChangesSummary,
} from "@modera/contracts";
export const isImageGenerationCall = (call: ToolCall) =>
  ["image_generate", "cli.imageGeneration"].includes(call.name);
export function generatedImageResult(message?: ChatMessage) {
  if (!message || message.outcome === "failed" || !message.images?.length)
    return undefined;
  try {
    const value = JSON.parse(message.content);
    if (value?.kind === "generated-image" && typeof value.path === "string")
      return { path: value.path as string, images: message.images };
  } catch {
    /* Not a generated image result. */
  }
  return undefined;
}

/** Keep saved images visible in older replies that relied on the separate image block. */
export function withGeneratedImageReferences(
  content: string,
  calls: readonly ToolCall[],
  results: ReadonlyMap<string, ChatMessage>,
) {
  let normalized = content.replace(/\\/g, "/");
  for (const call of calls) {
    if (call.name !== "image_generate") continue;
    const result = generatedImageResult(results.get(call.id));
    if (!result) continue;
    const path = result.path.replace(/\\/g, "/");
    if (normalized.includes(path) || normalized.includes(encodeURI(path)))
      continue;
    content += `\n\n![生成图片](<${path}>)`;
    normalized += path;
  }
  return content;
}

/** Older transcripts may still contain project-local generation artifact summaries. */
export function withoutGeneratedArtifacts(
  summary: RunChangesSummary,
  paths: readonly string[],
) {
  const artifacts = new Set(
    paths.flatMap((path) => {
      if (!/^generated-images\/[0-9a-f-]{36}\/image\.(png|jpg)$/.test(path))
        return [];
      return [path, path.replace(/image\.(png|jpg)$/, "metadata.json")];
    }),
  );
  const files = summary.files.filter(
    (file) => !artifacts.has(file.path.replace(/\\/g, "/")),
  );
  if (files.length === summary.files.length) return summary;
  if (!files.length) return undefined;
  return {
    ...summary,
    files,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
  };
}
