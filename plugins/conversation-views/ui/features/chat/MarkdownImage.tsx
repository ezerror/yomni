import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  boundedImageCanvas,
  ImagePreview,
  LoadedImagePreview,
  usePanelReader,
  useWorkspaceImage,
  workspaceImageMime,
} from "@yomni/ui-runtime";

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
  !!workspaceImageMime(localPath(src)) &&
  !/^[a-z][a-z0-9+.-]*:/i.test(localPath(src).replace(/^[a-z]:[\\/]/i, ""));
export function MarkdownImage({
  src = "",
  alt = "",
}: {
  src?: string | undefined;
  alt?: string | undefined;
}) {
  const { t } = useTranslation("core");
  const readPanels = usePanelReader();
  const path = isLocalImage(src) ? localPath(src) : "";
  const loadImage = useWorkspaceImage(path);
  const [source, setSource] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let active = true;
    let imageUrl: string | undefined;
    const controller = new AbortController();
    setSource(undefined);
    if (path) {
      void (async () => {
        const image = await loadImage(controller.signal);
        if (!active) return;
        const canvas = await boundedImageCanvas(
          new Uint8Array(await image.arrayBuffer()),
          image.type,
          900,
          700,
        ).catch(() => undefined);
        const blob = canvas
          ? await new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve, "image/png"),
            )
          : null;
        if (!active) return;
        imageUrl = URL.createObjectURL(blob ?? image);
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
  }, [src, path, loadImage]);
  if (!source)
    return <span className="message-image-fallback">{alt || src}</span>;
  const fileName = path.split(/[\\/]/).at(-1) || "";
  const label = alt || fileName || t("imagePreview.title");
  const close = () => setExpanded(false);
  return (
    <span className="message-inline-image">
      <button
        className="chat-image-trigger"
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={label}
      >
        <img src={source} alt={alt} loading="lazy" />
      </button>
      {expanded &&
        (path ? (
          <LoadedImagePreview
            key={path}
            load={loadImage}
            alt={label}
            fileName={fileName}
            onClose={close}
            onOpen={() => readPanels().openFile(path, label)}
          />
        ) : (
          <ImagePreview
            src={source}
            alt={label}
            onOpen={() => readPanels().openWeb(src, label)}
            onClose={close}
          />
        ))}
    </span>
  );
}
