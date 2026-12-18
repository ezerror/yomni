import type { ToolApprovalRequest } from "@yomni/contracts";
import type { applicationServices } from "@yomni/plugin-sdk/application-clients";

type Tools = ReturnType<typeof applicationServices>["tools"];
type Snapshot = readonly ToolApprovalRequest[];
type Listener = (pending: Snapshot, failed: boolean) => void;

function createFeed(tools: Tools) {
  const listeners = new Set<Listener>();
  let timer: ReturnType<typeof setTimeout>;
  let pending: Snapshot = [];
  let failed = false;
  let revision = 0;
  const publish = () => {
    for (const listener of listeners) listener(pending, failed);
  };
  async function poll() {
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
      if (listeners.size) timer = setTimeout(poll, 700);
    }
  }
  return {
    subscribe(listener: Listener) {
      listeners.add(listener);
      listener(pending, failed);
      if (listeners.size === 1) void poll();
      return () => {
        if (listeners.delete(listener) && !listeners.size) {
          clearTimeout(timer);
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
