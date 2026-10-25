import type { ChatMessage, ToolCall } from "@anypal/contracts";
import { GeneratedImage } from "./GeneratedImage";
import { ImageGenerationFrame } from "./ImageGenerationFrame";
import {
  generatedImageResult,
  isImageGenerationCall,
} from "./generated-image-results";
export function ConversationImages({
  calls,
  results,
  running,
  zh,
}: {
  calls: readonly ToolCall[];
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  zh: boolean;
}) {
  return (
    <>
      {calls.filter(isImageGenerationCall).map((call) => {
        const message = results.get(call.id),
          result = generatedImageResult(message);
        // Plugin results are displayed in the reply body; keep their live/error frame.
        if (call.name === "image_generate" && result) return null;
        const input = call.input as
          | { prompt?: unknown; revisedPrompt?: unknown; size?: unknown }
          | undefined;
        const prompt =
          typeof input?.prompt === "string"
            ? input.prompt
            : typeof input?.revisedPrompt === "string"
              ? input.revisedPrompt
              : undefined;
        const size = typeof input?.size === "string" ? input.size : undefined;
        return (
          <div className="conversation-image-result" key={call.id}>
            {result ? (
              result.images.map((image, index) => (
                <GeneratedImage
                  key={index}
                  image={image}
                  path={result.path}
                  zh={zh}
                  prompt={prompt}
                />
              ))
            ) : (
              <ImageGenerationFrame
                status={
                  message ? "error" : running ? "generating" : "interrupted"
                }
                zh={zh}
                prompt={prompt}
                size={size}
              />
            )}
          </div>
        );
      })}
    </>
  );
}
