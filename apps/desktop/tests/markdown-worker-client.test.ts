import { afterEach, expect, it, vi } from "vitest";
import type {
  MarkdownRequest,
  MarkdownResponse,
} from "../src/renderer/src/features/chat/markdown-parse";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function harness() {
  vi.resetModules();
  const workers: FakeWorker[] = [];
  class FakeWorker {
    onmessage?: (event: { data: MarkdownResponse }) => void;
    onerror?: (event: { message: string }) => void;
    requests: MarkdownRequest[] = [];
    terminated = false;
    constructor() {
      workers.push(this);
    }
    postMessage(request: MarkdownRequest) {
      this.requests.push(request);
    }
    terminate() {
      this.terminated = true;
    }
    complete() {
      const request = this.requests.at(-1)!;
      this.onmessage?.({
        data: { id: request.id, keys: [], prefix: 0, blocks: [] },
      });
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  return {
    workers,
    ...(await import(
      "../src/renderer/src/features/chat/markdown-worker-client"
    )),
  };
}

it("recovers after a transient worker load failure without retrying every streaming delta", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(10000);
  const h = await harness();
  const receive = vi.fn();
  h.requestMarkdown({}, "first", [], receive);
  h.workers[0]!.onerror?.({ message: "temporary-load-failure" });
  expect(receive).toHaveBeenCalledWith(
    expect.objectContaining({ error: "temporary-load-failure" }),
  );
  for (let i = 0; i < 100; i++) h.requestMarkdown({}, "delta", [], () => {});
  expect(h.workers).toHaveLength(1);
  expect(h.workers[0]!.terminated).toBe(true);
  vi.setSystemTime(12001);
  const recovered = vi.fn();
  h.requestMarkdown({}, "next document", [], recovered);
  expect(h.workers).toHaveLength(2);
  h.workers[1]!.complete();
  expect(recovered).toHaveBeenCalledWith(expect.objectContaining({ keys: [] }));
});

it("coalesces queued updates and never revives a viewer unmounted during scrolling", async () => {
  const h = await harness();
  const first = {},
    second = {};
  const removed = vi.fn(),
    receive = vi.fn();
  h.requestMarkdown(first, "in-flight", [], removed);
  h.requestMarkdown(second, "obsolete", [], receive);
  h.requestMarkdown(second, "latest", [], receive);
  h.cancelMarkdown(first);
  h.workers[0]!.complete();
  expect(removed).not.toHaveBeenCalled();
  expect(h.workers[0]!.requests.map((value) => value.content)).toEqual([
    "in-flight",
    "latest",
  ]);
  h.workers[0]!.complete();
  expect(receive).toHaveBeenCalledTimes(1);
});
