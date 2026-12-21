import React, { useLayoutEffect, useState } from "react";
import { WorkerPoolContext } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import type { PluginPanelResources } from "@yomni/contracts";
import { reserveLane, reviewWorker } from "./diff/review-worker";
import { usePagePreparation } from "@yomni/ui-runtime";
// @ts-expect-error The plugin builder embeds a self-contained local module worker.
import ReviewWorker from "./diff/highlight-worker?worker&inline";

const poolSize = 2;

// Reserve the default worker lanes during repository discovery. The live
// manager attaches its own clients before the provisional leases are dropped.
export function preparePanelResources(resources: PluginPanelResources) {
  for (let index = 0; index < poolSize; index++)
    reserveLane(() => new ReviewWorker(), resources, true, index);
}

function createPool(words: boolean, resources?: PluginPanelResources) {
  let index = 0;
  return new WorkerPoolManager(
    {
      poolSize,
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
    // The manager creates clients asynchronously, after the host drops its
    // preparation leases. Own these lanes for the lifetime of this pool.
    const lanes = resources ? Array.from({ length: poolSize }, (_, index) =>
      reserveLane(() => new ReviewWorker(), resources, words, index)) : [];
    setPool(manager);
    return () => {
      manager.terminate();
      for (const lane of lanes) lane.release();
    };
  }, [resources, words]);
  return pool ? (
    <WorkerPoolContext.Provider value={pool}>
      {children}
    </WorkerPoolContext.Provider>
  ) : null;
}
