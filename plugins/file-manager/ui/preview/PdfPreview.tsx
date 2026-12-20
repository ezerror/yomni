import React, { useEffect, useRef, useState } from "react";
import type { DocumentReaders } from "./document-readers";
import type {
  getDocument,
  PDFWorker,
  PDFDocumentProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";

function PdfPage({
  document,
  number,
}: {
  document: PDFDocumentProxy;
  number: number;
}) {
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!root.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry.isIntersecting),
      { rootMargin: "500px" },
    );
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!near) return;
    let active = true;
    let task:
      | ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]>
      | undefined;
    let page: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> | undefined;
    void document
      .getPage(number)
      .then(async (loaded) => {
        page = loaded;
        if (!active || !canvas.current || !root.current) return;
        const base = loaded.getViewport({ scale: 1 });
        const scale = Math.min(
          1.5,
          (root.current.clientWidth - 24) / base.width,
        );
        const density = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = loaded.getViewport({ scale: Math.max(0.1, scale) });
        const target = canvas.current;
        target.width = Math.ceil(viewport.width * density);
        target.height = Math.ceil(viewport.height * density);
        target.style.width = `${viewport.width}px`;
        target.style.height = `${viewport.height}px`;
        root.current.style.minHeight = `${viewport.height + 36}px`;
        task = loaded.render({
          canvas: target,
          viewport,
          transform: [density, 0, 0, density, 0, 0],
        });
        await task.promise;
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
      task?.cancel();
      if (canvas.current) {
        canvas.current.width = 0;
        canvas.current.height = 0;
      }
      // Rendering must finish/cancel before PDF.js can release a page's resources.
      if (task) void task.promise.catch(() => {}).then(() => page?.cleanup());
      else page?.cleanup();
    };
  }, [near, document, number]);
  return (
    <section
      ref={root}
      className="document-pdf-page"
      aria-label={`第 ${number} 页`}
    >
      {near && <canvas ref={canvas} />}
      {error && <p>此页无法渲染。</p>}
      <small>{number}</small>
    </section>
  );
}

export function PdfPreview({ source, readers }: { source: string; readers: DocumentReaders }) {
  const [document, setDocument] = useState<PDFDocumentProxy>();
  const [error, setError] = useState("");
  const [firstPage, setFirstPage] = useState(0);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setDocument(undefined);
    setError("");
    setFirstPage(0);
    let url: string | undefined;
    let port: Worker | undefined;
    let worker: PDFWorker | undefined;
    let loading: ReturnType<typeof getDocument> | undefined;
    const failure = (cause?: unknown) => {
      if (active)
        setError(
          (previous) =>
            previous ||
            (cause instanceof Error && /256 MiB|文件大小/.test(cause.message)
              ? cause.message
              : "无法预览此 PDF，请使用外部应用打开。"),
        );
    };
    const release = () => {
      const destroy = loading?.destroy();
      void Promise.resolve(destroy)
        .catch(() => {})
        .finally(() => {
          worker?.destroy();
          port?.terminate();
          if (url) URL.revokeObjectURL(url);
        });
    };
    void (async () => {
      const [response, { reader, worker: program }] = await Promise.all([
        fetch(source, { method: "HEAD", signal: controller.signal }),
        readers.pdf(),
      ]);
      if (!response.ok) throw new Error("无法读取 PDF。");
      const length = Number(response.headers.get("content-length"));
      if (!Number.isSafeInteger(length) || length <= 0)
        throw new Error("无法确认 PDF 文件大小，请重新打开或使用外部应用。");
      if (length > 256 * 1024 * 1024)
        throw new Error(
          "PDF 超过本应用 256 MiB 的预览保护上限，请使用外部应用打开。",
        );
      controller.signal.throwIfAborted();
      url = URL.createObjectURL(program);
      port = new Worker(url, { type: "module" });
      port.addEventListener("error", failure);
      worker = reader.PDFWorker.create({ port });
      loading = reader.getDocument({
        url: source,
        worker,
        useSystemFonts: true,
        rangeChunkSize: 256 * 1024,
        disableAutoFetch: true,
        disableStream: true,
      });
      loading.onPassword = () => {
        if (active) setError("此 PDF 需要密码，请使用外部应用打开。");
        release();
      };
      const loaded = await loading.promise;
      if (active) setDocument(loaded);
    })().catch((cause: unknown) => {
      failure(cause);
      release();
    });
    return () => {
      active = false;
      controller.abort();
      port?.removeEventListener("error", failure);
      release();
    };
  }, [source, readers]);
  if (error) return <p role="alert">{error}</p>;
  if (!document) return <p role="status">正在加载 PDF…</p>;
  return (
    <div className="document-pdf">
      {document.numPages > 20 && (
        <div className="document-controls">
          <button
            disabled={firstPage === 0}
            onClick={() => setFirstPage(Math.max(0, firstPage - 20))}
          >
            前 20 页
          </button>
          <span>
            {firstPage + 1}–{Math.min(firstPage + 20, document.numPages)} /{" "}
            {document.numPages} 页
          </span>
          <button
            disabled={firstPage + 20 >= document.numPages}
            onClick={() => setFirstPage(firstPage + 20)}
          >
            后 20 页
          </button>
        </div>
      )}
      {Array.from(
        { length: Math.min(20, document.numPages - firstPage) },
        (_, index) => (
          <PdfPage
            key={firstPage + index}
            document={document}
            number={firstPage + index + 1}
          />
        ),
      )}
    </div>
  );
}
