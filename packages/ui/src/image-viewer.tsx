import { useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { OverlayHostContext } from "./overlay-context.js";
import { ArrowUpRight, Download, Maximize2, Minus, Plus, X } from "./icons.js";
import { Button, IconButton } from "./primitives.js";
import { UiProvider } from "./provider.js";
import { Tooltip } from "./tooltip.js";

export interface ImageViewerLabels {
  title: string;
  close: string;
  loading: string;
  unavailable: string;
  zoomIn: string;
  zoomOut: string;
  actualSize: string;
  fit: string;
  open: string;
  download: string;
}

export function ImageViewer({
  src,
  alt,
  labels,
  failed,
  download,
  onOpen,
  onClose,
}: {
  src?: string | undefined;
  alt: string;
  labels: ImageViewerLabels;
  failed?: boolean | undefined;
  download?: string | undefined;
  onOpen?: (() => void) | undefined;
  onClose: () => void;
}) {
  const overlayHost = useContext(OverlayHostContext);
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const backdropPressed = useRef(false);
  const [space, setSpace] = useState({ width: 0, height: 0 });
  const [image, setImage] = useState<{
    src: string;
    width: number;
    height: number;
  }>();
  const [badSource, setBadSource] = useState<string>();
  const [zoom, setZoom] = useState<number>();
  useLayoutEffect(() => {
    if (!dialog || !viewport.current) return;
    const stage = viewport.current;
    closeButton.current?.setAttribute("autofocus", "");
    dialog.showModal();
    const resize = new ResizeObserver(([entry]) => {
      if (entry)
        setSpace({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
    });
    resize.observe(stage);
    return () => {
      resize.disconnect();
      dialog.close();
    };
  }, [dialog]);

  const loaded = image && image.src === src ? image : undefined;
  const unavailable = failed || (!!src && badSource === src);
  const fit =
    loaded && space.width && space.height
      ? Math.min(1, space.width / loaded.width, space.height / loaded.height)
      : 1;
  const scale = zoom ?? fit;
  const minimum = Math.min(0.1, fit);
  const changeZoom = (ratio: number) =>
    setZoom(Math.min(8, Math.max(minimum, scale * ratio)));
  const zoomPercent = `${Math.max(1, Math.round(scale * 100))}%`;
  return createPortal(
    <dialog
      ref={setDialog}
      className="yomni-image-viewer"
      aria-label={labels.title}
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      onPointerDown={(event) => {
        backdropPressed.current =
          event.target === event.currentTarget ||
          event.target === viewport.current;
      }}
      onClick={(event) => {
        if (
          backdropPressed.current &&
          (event.target === event.currentTarget ||
            event.target === viewport.current)
        )
          event.currentTarget.close();
        backdropPressed.current = false;
      }}
    >
      <UiProvider
        inheritTheme
        portalContainer={dialog ?? undefined}
        className="yomni-image-viewer-scope"
      >
        <div className="yomni-image-viewer-toolbar">
          <div className="yomni-image-viewer-zoom">
            <Tooltip content={labels.zoomOut} side="bottom">
              <IconButton
                variant="ghost"
                size="icon"
                aria-label={labels.zoomOut}
                disabled={!loaded || unavailable || scale <= minimum}
                onClick={() => changeZoom(0.8)}
              >
                <Minus size={15} />
              </IconButton>
            </Tooltip>
            <Tooltip content={labels.actualSize} side="bottom">
              <Button
                variant="ghost"
                className="yomni-image-viewer-percent"
                disabled={!loaded || unavailable}
                aria-label={`${labels.actualSize} (${zoomPercent})`}
                onClick={() => setZoom(1)}
              >
                {loaded && !unavailable ? zoomPercent : "—"}
              </Button>
            </Tooltip>
            <Tooltip content={labels.zoomIn} side="bottom">
              <IconButton
                variant="ghost"
                size="icon"
                aria-label={labels.zoomIn}
                disabled={!loaded || unavailable || scale >= 8}
                onClick={() => changeZoom(1.25)}
              >
                <Plus size={15} />
              </IconButton>
            </Tooltip>
          </div>
          <Tooltip content={labels.fit} side="bottom">
            <IconButton
              variant="ghost"
              size="icon"
              aria-label={labels.fit}
              disabled={!loaded || unavailable}
              onClick={() => setZoom(undefined)}
            >
              <Maximize2 size={15} />
            </IconButton>
          </Tooltip>
          {onOpen && (
            <Tooltip content={labels.open} side="bottom">
              <IconButton
                variant="ghost"
                size="icon"
                aria-label={labels.open}
                onClick={() => {
                  dialog?.close();
                  onOpen();
                }}
              >
                <ArrowUpRight size={16} />
              </IconButton>
            </Tooltip>
          )}
          {download && src && !unavailable && (
            <Tooltip content={labels.download} side="bottom">
              <IconButton
                asChild
                variant="ghost"
                size="icon"
                aria-label={labels.download}
              >
                <a href={src} download={download}>
                  <Download size={15} />
                </a>
              </IconButton>
            </Tooltip>
          )}
          <Tooltip content={labels.close} side="bottom">
            <IconButton
              ref={closeButton}
              variant="ghost"
              size="icon"
              aria-label={labels.close}
              onClick={() => dialog?.close()}
            >
              <X size={16} />
            </IconButton>
          </Tooltip>
        </div>
        <div
          ref={viewport}
          className="yomni-image-viewer-viewport"
          tabIndex={zoom !== undefined && zoom > fit ? 0 : undefined}
        >
          {src && !unavailable && (
            <img
              key={src}
              src={src}
              alt={alt}
              draggable={false}
              style={
                loaded
                  ? { width: loaded.width * scale }
                  : { visibility: "hidden" }
              }
              onLoad={({ currentTarget }) =>
                setImage({
                  src,
                  width: currentTarget.naturalWidth,
                  height: currentTarget.naturalHeight,
                })
              }
              onError={() => setBadSource(src)}
            />
          )}
          {(unavailable || !loaded) && (
            <span className="yomni-image-viewer-status" role="status">
              {unavailable ? labels.unavailable : labels.loading}
            </span>
          )}
        </div>
      </UiProvider>
    </dialog>,
    overlayHost ?? document.body,
  );
}
