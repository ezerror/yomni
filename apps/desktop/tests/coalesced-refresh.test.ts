import { expect, it, vi } from "vitest";
import { coalescedRefresh } from "../src/renderer/src/features/chat/coalesced-refresh";
it("runs one active refresh and the latest trailing scope under a save burst", async () => {
  const schedule = coalescedRefresh();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = vi.fn(() => gate),
    stale = vi.fn(async () => {}),
    latest = vi.fn(async () => {});
  const running = schedule(first);
  await Promise.resolve();
  for (let i = 0; i < 100; i++) schedule(stale);
  const last = schedule(latest);
  expect(first).toHaveBeenCalledTimes(1);
  expect(latest).not.toHaveBeenCalled();
  release();
  await Promise.all([running, last]);
  expect(stale).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
});
it("recovers after a failed refresh", async () => {
  const schedule = coalescedRefresh();
  await expect(
    schedule(async () => {
      throw Error("timeout");
    }),
  ).rejects.toThrow("timeout");
  const retry = vi.fn(async () => {});
  await schedule(retry);
  expect(retry).toHaveBeenCalledTimes(1);
});

it("drains the latest scope after an active refresh fails and waits for its result", async () => {
  const schedule = coalescedRefresh();
  let rejectFirst!: (cause: Error) => void;
  let releaseLatest!: () => void;
  const firstGate = new Promise<void>((_, reject) => {
    rejectFirst = reject;
  });
  const latestGate = new Promise<void>((resolve) => {
    releaseLatest = resolve;
  });
  const stale = vi.fn(async () => {});
  const latest = vi.fn(() => latestGate);
  const first = schedule(() => firstGate);
  await Promise.resolve();
  schedule(stale);
  const queued = schedule(latest);
  let settled = false;
  const completion = Promise.all([first, queued]).then(() => {
    settled = true;
  });
  rejectFirst(Error("old project timed out"));
  await vi.waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
  expect(stale).not.toHaveBeenCalled();
  expect(settled).toBe(false);
  releaseLatest();
  await completion;
});

it("reports the trailing refresh failure and accepts another refresh afterwards", async () => {
  const schedule = coalescedRefresh();
  let rejectFirst!: (cause: Error) => void;
  const firstGate = new Promise<void>((_, reject) => {
    rejectFirst = reject;
  });
  const first = schedule(() => firstGate);
  await Promise.resolve();
  const queued = schedule(async () => {
    throw Error("latest project failed");
  });
  const outcome = expect(Promise.all([first, queued])).rejects.toThrow(
    "latest project failed",
  );
  rejectFirst(Error("old project failed"));
  await outcome;
  const retry = vi.fn(async () => {});
  await schedule(retry);
  expect(retry).toHaveBeenCalledTimes(1);
});
