import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageViewer } from "@yomni/ui/image-viewer";
import { useStableEvent } from "../hooks/useStableEvent";

type PreviewProps = {
  alt: string;
  onClose: () => void;
  onOpen?: (() => void) | undefined;
};

export function ImagePreview(
  props: PreviewProps & {
    src?: string | undefined;
    failed?: boolean | undefined;
    download?: string | undefined;
  },
) {
  const { t } = useTranslation("core");
  return (
    <ImageViewer
      {...props}
      labels={{
        title: t("imagePreview.title"),
        loading: t("imagePreview.loading"),
        unavailable: t("imagePreview.unavailable"),
        zoomIn: t("imagePreview.zoomIn"),
        zoomOut: t("imagePreview.zoomOut"),
        actualSize: t("imagePreview.actualSize"),
        fit: t("imagePreview.fit"),
        open: t("imagePreview.open"),
        download: t("imagePreview.download"),
        close: t("attachments.closeImage"),
      }}
    />
  );
}

export function LoadedImagePreview({
  load,
  fileName,
  onLoadFailure,
  ...props
}: PreviewProps & {
  load: (signal: AbortSignal) => Promise<Blob>;
  fileName: string;
  onLoadFailure?: (() => void) | undefined;
}) {
  const [source, setSource] = useState<string>();
  const [failed, setFailed] = useState(false);
  const reportFailure = useStableEvent(() => {
    setFailed(true);
    onLoadFailure?.();
  });
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    setSource(undefined);
    setFailed(false);
    void load(controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSource(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) reportFailure();
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [load, reportFailure]);
  return (
    <ImagePreview {...props} src={source} failed={failed} download={fileName} />
  );
}
