import type { PluginPanelResources } from "@yomni/contracts";
import type { WorkerRequest, WorkerResponse } from "@pierre/diffs/worker";

// Only the grammar engine is shared. Each manager keeps its own queue,
// cancellation, AST cache and request ids, even for identical filenames.
function createLane(worker: Worker) {
  let next = 0;
  const pending = new Map<string, { client: EventTarget; id: string }>();
  const clients = new Set<EventTarget>();
  worker.addEventListener("message", ({ data }: MessageEvent<WorkerResponse>) => {
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    request.client.dispatchEvent(new MessageEvent("message", {
      data: { ...data, id: request.id },
    }));
  });
  worker.addEventListener("error", (event) => {
    pending.clear();
    for (const client of [...clients]) {
      client.dispatchEvent(new ErrorEvent("error", { message: event.message, error: event.error }));
    }
  });
  return {
    value: {
      connect(release: () => void) {
        const client = new EventTarget();
        clients.add(client);
        // The diffs worker adapter only needs messaging, events and terminate.
        return Object.assign(client, {
          postMessage(request: WorkerRequest) {
            if (!clients.has(client)) return;
            const id = String(++next);
            pending.set(id, { client, id: request.id });
            try {
              worker.postMessage({ ...request, id });
            } catch (error) {
              pending.delete(id);
              throw error;
            }
          },
          terminate() {
            if (!clients.delete(client)) return;
            for (const [id, request] of pending) {
              if (request.client === client) pending.delete(id);
            }
            release();
          },
        }) as Worker;
      },
    },
    dispose() {
      pending.clear();
      clients.clear();
      worker.terminate();
    },
  };
}

export function reserveLane(
  create: () => Worker, resources: PluginPanelResources, words: boolean, index: number,
) {
  return resources.acquire(`diff:${words}:${index}`, () => createLane(create()));
}

export function reviewWorker(
  create: () => Worker,
  resources: PluginPanelResources | undefined,
  words: boolean,
  index: number,
): Worker {
  if (!resources) return create();
  // Render options apply to the entire worker. Never mix different modes.
  const lease = reserveLane(create, resources, words, index);
  return lease.value.connect(lease.release);
}
