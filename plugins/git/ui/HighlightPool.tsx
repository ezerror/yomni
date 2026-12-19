import React, { useEffect, useState } from "react";
import { WorkerPoolContext } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
// @ts-expect-error The plugin builder embeds a self-contained local module worker.
import ReviewWorker from "./diff/highlight-worker?worker&inline";

/** A panel owns its workers and plaintext caches; disposal drops both. */
export function HighlightPool({ children }: { children: React.ReactNode }) {
  const [pool] = useState(
    () =>
      new WorkerPoolManager(
        {
          poolSize: 2,
          totalASTLRUCacheSize: 80,
          workerFactory: () => new ReviewWorker(),
        },
        {
          theme: { light: "pierre-light", dark: "pierre-dark" },
          preferredHighlighter: "shiki-js",
          langs: [],
        },
      ),
  );
  useEffect(() => () => pool.terminate(), [pool]);
  return (
    <WorkerPoolContext.Provider value={pool}>
      {children}
    </WorkerPoolContext.Provider>
  );
}
