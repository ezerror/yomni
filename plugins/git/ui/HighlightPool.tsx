import React, { useLayoutEffect, useState } from "react";
import { WorkerPoolContext } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import type { PluginPanelResources } from "@yomni/contracts";
import { reviewWorker } from "./diff/review-worker";
import { usePagePreparation } from "@yomni/ui-runtime";
// @ts-expect-error The plugin builder embeds a self-contained local module worker.
import ReviewWorker from "./diff/highlight-worker?worker&inline";

function createPool(words: boolean, resources?: PluginPanelResources) {
  let index = 0;
  return new WorkerPoolManager(
    {
      poolSize: 2,
      totalASTLRUCacheSize: 80,
      workerFactory: () => reviewWorker(() => new ReviewWorker(), resources, words, index++),
    },
    {
      theme: { light: "pierre-light", dark: "pierre-dark" },
      preferredHighlighter: "shiki-js",
      lineDiffType: words ? "word-alt" : "none",
      langs: [],
    },
  );
}

export function HighlightPool({
  children,
  resources,
  words = false,
}: {
  children: React.ReactNode;
  resources?: PluginPanelResources | undefined;
  words?: boolean;
}) {
  const [pool, setPool] = useState<WorkerPoolManager>();
  usePagePreparation(!pool);
  useLayoutEffect(() => {
    const manager = createPool(words, resources);
    setPool(manager);
    return () => manager.terminate();
  }, [resources, words]);
  return pool ? (
    <WorkerPoolContext.Provider value={pool}>
      {children}
    </WorkerPoolContext.Provider>
  ) : null;
}
