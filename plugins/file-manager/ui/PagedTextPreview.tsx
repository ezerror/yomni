import React, { useEffect, useRef, useState } from "react";
import type { FileData } from "./state/file-tabs";

export function PagedTextPreview({
  file,
  load,
}: {
  file: FileData;
  load(offset: number, version: string): Promise<FileData>;
}) {
  const [page, setPage] = useState(file);
  const [history, setHistory] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const scroller = useRef<HTMLPreElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function navigate(offset: number, previous: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await load(offset, file.version);
      if (!alive.current) return;
      if (!next.textPage || next.version !== file.version)
        throw new Error("文件已变化，请重新打开。");
      setHistory((items) =>
        previous ? items.slice(0, -1) : [...items, page.textPage!.offset],
      );
      setPage(next);
      if (scroller.current) scroller.current.scrollTop = 0;
    } catch {
      if (alive.current)
        setError(
          "无法读取下一页，文件可能已变化或访问已失效。请重新打开文件。",
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <div className="file-paged-text">
      <div className="file-preview-controls">
        <span>
          大文件分页只读 · 第 {history.length + 1} 页 · 共{" "}
          {(file.size / 1024 / 1024).toFixed(1)} MiB
        </span>
        <button
          disabled={busy || !history.length}
          onClick={() => void navigate(history.at(-1)!, true)}
        >
          上一页
        </button>
        <button
          disabled={busy || page.textPage?.eof}
          onClick={() => void navigate(page.textPage!.nextOffset, false)}
        >
          下一页
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <pre ref={scroller} tabIndex={0}>
        {page.content}
      </pre>
    </div>
  );
}
