import { useEffect, useState } from "react";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { ImagePreview } from "./ImagePreview";

function localPath(src: string) {
  try {
    if (src.startsWith("file:")) {
      const url = new URL(src);
      if (url.hostname) return "";
      return decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, "$1");
    }
    return decodeURIComponent(src);
  } catch {
    return src;
  }
}
export const isLocalImage = (src: string) =>
  /\.(png|jpe?g|webp|gif|bmp)$/i.test(localPath(src)) &&
  !/^[a-z][a-z0-9+.-]*:/i.test(localPath(src).replace(/^[a-z]:[\\/]/i, ""));
export function MarkdownImage({
  src = "",
  alt = "",
}: {
  src?: string | undefined;
  alt?: string | undefined;
}) {
  const { projectId, sessionId } = usePluginUi();
  const [source, setSource] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let active = true;
    setSource(undefined);
    if (isLocalImage(src) && projectId && sessionId) {
      void window.modera.attachments
        .localImage(projectId, sessionId, localPath(src))
        .then((value) => {
          if (active && value) setSource(value);
        })
        .catch(() => {});
    } else if (/^https?:\/\//i.test(src)) setSource(src);
    return () => {
      active = false;
    };
  }, [src, projectId, sessionId]);
  if (!source)
    return <span className="message-image-fallback">{alt || src}</span>;
  return (
    <span className="message-inline-image">
      <button
        className="chat-image-trigger"
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={alt || "图片预览 / Image preview"}
      >
        <img src={source} alt={alt} loading="lazy" />
      </button>
      {expanded && (
        <ImagePreview
          src={source}
          alt={alt || "图片预览 / Image preview"}
          onClose={() => setExpanded(false)}
        />
      )}
    </span>
  );
}
