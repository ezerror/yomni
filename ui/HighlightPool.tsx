import React, { useEffect, useState } from "react";
import { WorkerPoolContext } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
// @ts-expect-error Build-time text import; never loads code from the network.
import workerSource from "@pierre/diffs/worker/worker-portable.js?raw";

/** A panel owns its workers and plaintext caches; disposal drops both. */
export function HighlightPool({ children }: { children: React.ReactNode }) {
  const [pool] = useState(
    () =>
      new WorkerPoolManager(
        {
          poolSize: 2,
          totalASTLRUCacheSize: 80,
          workerFactory: () => {
            const url = URL.createObjectURL(
              new Blob([workerSource], { type: "text/javascript" }),
            );
            try {
              return new Worker(url, { type: "module" });
            } finally {
              URL.revokeObjectURL(url);
            }
          },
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
