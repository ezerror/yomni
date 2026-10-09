import { useState } from "react";
import type { ToolImage } from "@modera/contracts";
import { ImagePreview } from "./ImagePreview";
export function GeneratedImage({
  image,
  zh,
}: {
  image: ToolImage;
  path: string;
  zh: boolean;
  prompt?: string | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const src = `data:${image.mimeType};base64,${image.data}`;
  const alt = zh ? "生成图片" : "Generated image";
  return (
    <figure className="generated-image">
      <button
        type="button"
        className="chat-image-trigger"
        onClick={() => setExpanded(true)}
        aria-label={zh ? "放大生成图片" : "Enlarge generated image"}
      >
        <img className="tool-image" src={src} alt={alt} />
      </button>
      {expanded && (
        <ImagePreview src={src} alt={alt} onClose={() => setExpanded(false)} />
      )}
    </figure>
  );
}
