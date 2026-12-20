import React, { createContext, useContext, useEffect, useState } from "react";
import { WorkerPoolContext } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
// @ts-expect-error The plugin builder embeds a self-contained local module worker.
import EditorWorker from "./editor/highlight-worker?worker&inline";

function createPanelWorkers() {
  let pool: WorkerPoolManager | undefined;
  return {
    acquire: () =>
      (pool ??= new WorkerPoolManager(
        {
          poolSize: 2,
          totalASTLRUCacheSize: 80,
          workerFactory: () => new EditorWorker(),
        },
        {
          theme: { light: "pierre-light", dark: "pierre-dark" },
          preferredHighlighter: "shiki-js",
          langs: [],
        },
      )),
    release() {
      pool?.terminate();
      pool = undefined;
    },
  };
}

const PanelWorkers = createContext<ReturnType<
  typeof createPanelWorkers
> | null>(null);

/** A panel owns its workers and plaintext caches; disposal drops both. */
export function HighlightPool({ children }: { children: React.ReactNode }) {
  const [workers] = useState(createPanelWorkers);
  useEffect(() => workers.release, [workers]);
  return (
    <PanelWorkers.Provider value={workers}>{children}</PanelWorkers.Provider>
  );
}

/** The live editor tokenizes locally. Only read-only code and conflict views need workers. */
export function HighlightScope({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}) {
  const workers = useContext(PanelWorkers);
  return (
    <WorkerPoolContext.Provider value={active ? workers?.acquire() : undefined}>
      {children}
    </WorkerPoolContext.Provider>
  );
}
