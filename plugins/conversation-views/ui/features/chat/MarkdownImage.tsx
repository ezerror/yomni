import { useEffect, useState } from "react";
import { usePluginUi } from "@anypal/ui-runtime";
import { ImagePreview } from "@anypal/ui-runtime";
import { applicationServices } from "@anypal/plugin-sdk/application-clients";
import { conversationWorkspace } from "../../app/conversation-workspace";
import { domainProjectId } from "../../app/project-scope";
import { boundedImageCanvas } from "@anypal/ui-runtime";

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
    let imageUrl: string | undefined;
    const controller = new AbortController();
    setSource(undefined);
    if (isLocalImage(src)) {
      void (async () => {
        const workspace = await conversationWorkspace(projectId, sessionId);
        if (!workspace.path || !active) return;
        const project = domainProjectId(projectId);
        const { bytes } = await applicationServices()
          .filesystem.withScope({
            ...(project ? { projectId: project } : {}),
            ...(sessionId ? { sessionId } : {}),
            signal: controller.signal,
          })
          .readBytes({ workspacePath: workspace.path, path: localPath(src) });
        if (!active) return;
        const extension = localPath(src).split(".").pop()?.toLowerCase();
        const mimeType =
          extension === "jpg" || extension === "jpeg"
            ? "image/jpeg"
            : `image/${extension}`;
        const canvas = await boundedImageCanvas(bytes, mimeType, 1800, 1400);
        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (value) =>
              value
                ? resolve(value)
                : reject(new Error("Image preview is unavailable.")),
            "image/png",
          ),
        );
        if (!active) return;
        imageUrl = URL.createObjectURL(blob);
        return imageUrl;
      })()
        .then((value) => {
          if (active && value) setSource(value);
        })
        .catch(() => {});
    } else if (/^https?:\/\//i.test(src)) setSource(src);
    return () => {
      active = false;
      controller.abort();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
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
