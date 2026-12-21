import { expect, it, vi } from "vitest";
import type { PluginPanelResources } from "@yomni/contracts";
import { reviewWorker } from "../ui/diff/review-worker";

it("routes identical local request IDs and drops late replies to a closed panel", () => {
  const send = vi.fn();
  const release = vi.fn();
  const worker = Object.assign(new EventTarget(), { postMessage: send, terminate: vi.fn() });
  const create = () => worker as unknown as Worker;
  const records = new Map<string, unknown>();
  const resources: PluginPanelResources = {
    acquire<T>(key: string, factory: () => { value: T; dispose(): void }) {
      if (!records.has(key)) records.set(key, factory().value);
      return { value: records.get(key) as T, release };
    },
  };
  const a = reviewWorker(create, resources, true, 0);
  const b = reviewWorker(create, resources, true, 0);
  const left = vi.fn(), right = vi.fn();
  a.addEventListener("message", left);
  b.addEventListener("message", right);
  a.postMessage({ id: "local", type: "diff" });
  b.postMessage({ id: "local", type: "diff" });
  const respond = (index: number) => worker.dispatchEvent(new MessageEvent("message", {
    data: { id: send.mock.calls[index]![0].id, index },
  }));
  a.terminate();
  a.terminate();
  respond(1);
  respond(0);
  expect(left).not.toHaveBeenCalled();
  expect(right).toHaveBeenCalledOnce();
  expect(right.mock.calls[0]![0].data).toEqual({ id: "local", index: 1 });
  expect(release).toHaveBeenCalledOnce();
  b.terminate();
  expect(release).toHaveBeenCalledTimes(2);
  expect(reviewWorker(create, undefined, true, 0)).toBe(worker);
});
