import React, { useEffect, useRef, useState } from "react";

export function MediaPreview({
  source,
  kind,
  visible,
}: {
  source: string;
  kind: "audio" | "video";
  visible: boolean;
}) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!visible) media.current?.pause();
  }, [visible]);
  useEffect(() => {
    setFailed(false);
  }, [source]);
  const props = {
    ref: media,
    src: source,
    controls: true,
    preload: "metadata",
    onError: () => setFailed(true),
  };
  return (
    <div className="file-media-preview">
      {kind === "video" ? (
        <video {...props} playsInline />
      ) : (
        <audio {...props} />
      )}
      {failed && (
        <p role="alert">
          无法播放此媒体，编码可能不受支持或文件已变化。请重新打开文件，或使用右上角“打开”选择外部应用。
        </p>
      )}
    </div>
  );
}
