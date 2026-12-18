import { afterEach, expect, it, vi } from "vitest";
import { approvalFeed } from "../ui/features/chat/approval-feed";

afterEach(() => { vi.useRealTimers(); });

it("shares one approvals poll, discards stale results and stops with the last pane", async () => {
  vi.useFakeTimers();
  const pending = [{ id: "old" }];
  let release!: () => void;
  const approvals = vi.fn().mockResolvedValue({ pending: [] })
    .mockResolvedValueOnce({ pending })
    .mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ pending });
    }));
  const tools = { approvals } as never;
  const first = vi.fn(), second = vi.fn();
  const off = approvalFeed(tools).subscribe(first);
  const stop = approvalFeed(tools).subscribe(second);
  await vi.advanceTimersByTimeAsync(0);
  expect(approvals).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenLastCalledWith(pending, false);
  off();
  await vi.advanceTimersByTimeAsync(700);
  approvalFeed(tools).resolved("old");
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(second).toHaveBeenLastCalledWith([], false);
  expect(first).toHaveBeenLastCalledWith(pending, false);
  stop();
  await vi.advanceTimersByTimeAsync(1400);
  expect(approvals).toHaveBeenCalledTimes(2);
});
