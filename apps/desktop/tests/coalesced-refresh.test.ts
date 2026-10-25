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
