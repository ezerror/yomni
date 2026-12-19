import type { WorkerRequest } from "@pierre/diffs/worker";
import typescript from "@shikijs/langs-precompiled/typescript";
import tsx from "@shikijs/langs-precompiled/tsx";

// Construct the precompiled language inside this worker. Structured clone
// strips the capture metadata from an EmulatedRegExp sent by the main thread.
self.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  if (!("resolvedLanguages" in event.data)) return;
  for (const language of event.data.resolvedLanguages ?? []) {
    if (language.name === "typescript") language.data = typescript;
    if (language.name === "tsx") language.data = tsx;
  }
});

// Install the library listener after ours; a bare side-effect import of this
// entry is removed by bundlers following its package's sideEffects list.
await import("@pierre/diffs/worker/worker.js");
