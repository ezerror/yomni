import type { ToolApprovalRequest } from "@yomni/contracts";
import type { applicationServices } from "@yomni/plugin-sdk/application-clients";

type Tools = ReturnType<typeof applicationServices>["tools"];
type Snapshot = readonly ToolApprovalRequest[];
type Listener = (pending: Snapshot, failed: boolean) => void;

function createFeed(tools: Tools) {
  const listeners = new Set<Listener>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  let reading = false;
  let dirty = false;
  let pending: Snapshot = [];
  let failed = false;
  let revision = 0;
  const publish = () => {
    for (const listener of listeners) listener(pending, failed);
  };
  function schedule() {
    clearTimeout(timer);
    if (listeners.size) timer = setTimeout(poll, stop && !failed ? 30_000 : 700);
  }
  async function poll() {
    if (!listeners.size) return;
    if (reading) {
      dirty = true;
      return;
    }
    clearTimeout(timer);
    reading = true;
    const version = revision;
    try {
      const { pending: next } = await tools.approvals();
      if (revision !== version || !listeners.size) return;
      if (failed || next.length !== pending.length ||
          next.some((item, index) => item.id !== pending[index]?.id)) {
        failed = false;
        pending = next;
        publish();
      }
    } catch {
      if (!failed && listeners.size && revision === version) {
        failed = true;
        publish();
      }
    } finally {
      reading = false;
      if (dirty) {
        dirty = false;
        void poll();
      } else schedule();
    }
  }
  function observe() {
    if (typeof tools.changes !== "function") return;
    const controller = new AbortController();
    let stream: ReturnType<Tools["changes"]> | undefined;
    stop = () => {
      controller.abort();
      void stream?.return?.().catch(() => {});
    };
    void (async () => {
      try {
        stream = tools.changes(controller.signal);
        for await (const _ of stream) {
          if (controller.signal.aborted) return;
          revision++;
          void poll();
        }
      } catch {
        // A disconnected event channel must not hide an approval prompt.
      } finally {
        if (!controller.signal.aborted) {
          stop = undefined;
          schedule();
        }
      }
    })();
  }
  return {
    subscribe(listener: Listener) {
      listeners.add(listener);
      listener(pending, failed);
      if (listeners.size === 1) {
        observe();
        void poll();
      }
      return () => {
        if (listeners.delete(listener) && !listeners.size) {
          clearTimeout(timer);
          stop?.();
          stop = undefined;
          feeds.delete(tools);
        }
      };
    },
    resolved(id: string) {
      revision++;
      pending = pending.filter((item) => item.id !== id);
      publish();
    },
  };
}

const feeds = new WeakMap<Tools, ReturnType<typeof createFeed>>();
export function approvalFeed(tools: Tools) {
  let feed = feeds.get(tools);
  if (!feed) {
    feed = createFeed(tools);
    feeds.set(tools, feed);
  }
  return feed;
}
