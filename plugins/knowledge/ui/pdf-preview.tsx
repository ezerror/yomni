import React, { useEffect, useRef, useState } from "react";
import { Button, Dialog } from "@anypal/ui";

/** Render local PDF bytes inside the plugin surface without a browser PDF viewer or worker. */
export function PdfPreview({
  bytes,
  onClose,
  parser: loadParser,
}: {
  bytes: Uint8Array;
  onClose(): void;
  parser(): Promise<typeof import("./import-document.ts")>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError(false);
    void (async () => {
      const parser = await loadParser();
      if (!canvas.current) return;
      const count = await parser.renderPdfPage(bytes, page, canvas.current);
      if (active) setPages(count);
    })()
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [bytes, page]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="原文件预览"
      footer={
        <>
          <Button
            size="small"
            disabled={busy || page <= 1}
            onClick={() => setPage((value) => value - 1)}
          >
            上一页
          </Button>
          <span role="status">
            {pages ? `${page} / ${pages}` : "正在加载…"}
          </span>
          <Button
            size="small"
            disabled={busy || !pages || page >= pages}
            onClick={() => setPage((value) => value + 1)}
          >
            下一页
          </Button>
          <Button size="small" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <div className="knowledge-pdf-preview">
        {error && <p role="alert">无法预览此文件，请下载原文件后打开。</p>}
        <canvas ref={canvas} aria-label="PDF 页面" />
      </div>
    </Dialog>
  );
}
