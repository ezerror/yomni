import React, { useLayoutEffect, useState } from "react";
import { WorkerPoolContext } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import type { PluginPanelResources } from "@yomni/contracts";
import { createReviewDiffCache } from "./diff/diff-model";
import { reserveLane, reviewWorker } from "./diff/review-worker";
import { usePagePreparation } from "@yomni/ui-runtime";
// @ts-expect-error The plugin builder embeds a self-contained local module worker.
import ReviewWorker from "./diff/highlight-worker?worker&inline";

export const ReviewDiffCache = React.createContext<ReturnType<typeof createReviewDiffCache>["value"] | undefined>(undefined);
const poolSize = 2;

// Reserve the default worker lanes during repository discovery. The live
// manager attaches its own clients before the provisional leases are dropped.
export function preparePanelResources(resources: PluginPanelResources) {
  for (let index = 0; index < poolSize; index++)
    reserveLane(() => new ReviewWorker(), resources, true, index);
}

// Only the shared content parser can issue a matching project key. Each
// manager still owns its tasks, cancellation and LRU. Consult live peers
// without retaining a second copy or sharing the manager's mutable state.
type DiffInput = Parameters<WorkerPoolManager["getDiffResultCache"]>[0];
type ReadHighlight = WorkerPoolManager["getDiffResultCache"];
class ReviewPool extends WorkerPoolManager {
  peers?: Set<ReadHighlight>;
  readonly readLocal: ReadHighlight = diff =>
    diff.cacheKey?.startsWith("project:") ? super.getDiffResultCache(diff) : undefined;

  override getDiffResultCache(diff: DiffInput) {
    const cached = super.getDiffResultCache(diff);
    if (cached || !this.peers || !diff.cacheKey?.startsWith("project:")) return cached;
    for (const peer of this.peers) {
      if (peer === this.readLocal) continue;
      const result = peer(diff);
      if (result) return result;
    }
  }
}

function createPool(words: boolean, resources?: PluginPanelResources) {
  let index = 0;
  return new ReviewPool(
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
  const [pool, setPool] = useState<{ manager: WorkerPoolManager; parse: React.ContextType<typeof ReviewDiffCache> }>();
  usePagePreparation(!pool);
  useLayoutEffect(() => {
    const manager = createPool(words, resources);
    // The manager creates clients asynchronously, after the host drops its
    // preparation leases. Own these lanes for the lifetime of this pool.
    const lanes = resources ? Array.from({ length: poolSize }, (_, index) =>
      reserveLane(() => new ReviewWorker(), resources, words, index)) : [];
    const parsed = resources?.acquire("parsed-diffs", createReviewDiffCache);
    const peers = resources?.acquire("highlighted-diffs:" + words, () => {
      const value = new Set<ReadHighlight>();
      return { value, dispose: () => value.clear() };
    });
    if (peers) {
      manager.peers = peers.value;
      manager.peers.add(manager.readLocal);
    }
    setPool({ manager, parse: parsed?.value });
    return () => {
      peers?.value.delete(manager.readLocal);
      peers?.release();
      parsed?.release();
      manager.terminate();
      for (const lane of lanes) lane.release();
    };
  }, [resources, words]);
  return pool ? (
    <WorkerPoolContext.Provider value={pool.manager}>
      <ReviewDiffCache.Provider value={pool.parse}>{children}</ReviewDiffCache.Provider>
    </WorkerPoolContext.Provider>
  ) : null;
}
