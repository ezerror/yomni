import { useState } from "react";
import type { ToolImage } from "@modera/contracts";
import { ImageGenerationFrame } from "./ImageGenerationFrame";
export function GeneratedImage({
  image,
  path,
  zh,
  prompt,
}: {
  image: ToolImage;
  path: string;
  zh: boolean;
  prompt?: string | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const src = `data:${image.mimeType};base64,${image.data}`;
  return (
    <figure className="generated-image">
      <ImageGenerationFrame status="complete" zh={zh} prompt={prompt}><button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={zh ? "放大生成图片" : "Enlarge generated image"}
      >
        <img
          className="tool-image"
          src={src}
          alt={zh ? "生成图片" : "Generated image"}
        />
      </button></ImageGenerationFrame>
      <figcaption title={path}>
        {zh ? "原图已保存到项目" : "Original image saved to project"}
      </figcaption>
      <a
        href={src}
        download={
          image.mimeType === "image/jpeg"
            ? "generated-image.jpg"
            : "generated-image.png"
        }
      >
        {zh ? "保存图片" : "Save image"}
      </a>{" "}
      <button
        type="button"
        onClick={(event) =>
          event.currentTarget.dispatchEvent(
            new CustomEvent("modera:image-edit", {
              bubbles: true,
              detail: { path },
            }),
          )
        }
      >
        {zh ? "再次编辑" : "Edit again"}
      </button>
      {expanded && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={zh ? "图片预览" : "Image preview"}
          className="generated-image-preview"
          onClick={() => setExpanded(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setExpanded(false);
          }}
        >
          <button type="button" autoFocus onClick={() => setExpanded(false)}>
            {zh ? "关闭" : "Close"}
          </button>
          <img src={src} alt={zh ? "生成图片" : "Generated image"} />
        </div>
      )}
    </figure>
  );
}
