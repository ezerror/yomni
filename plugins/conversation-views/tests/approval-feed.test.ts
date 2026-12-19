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

it("follows approval events across panes and resumes polling when the channel closes", async () => {
  vi.useFakeTimers();
  const approvals = vi.fn().mockResolvedValue({ pending: [] });
  const tick = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  const changes = vi.fn(async function* () {
    await tick.promise;
    yield 1;
    await end.promise;
  });
  const tools = { approvals, changes } as never;
  const second = vi.fn();
  const off = approvalFeed(tools).subscribe(vi.fn());
  const stop = approvalFeed(tools).subscribe(second);
  await vi.advanceTimersByTimeAsync(3500);
  expect(changes).toHaveBeenCalledOnce();
  expect(approvals).toHaveBeenCalledOnce();
  const pending = [{ id: "permission" }];
  approvals.mockResolvedValue({ pending });
  tick.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(second).toHaveBeenLastCalledWith(pending, false);
  expect(approvals).toHaveBeenCalledTimes(2);
  off();
  end.resolve();
  await vi.advanceTimersByTimeAsync(701);
  expect(approvals).toHaveBeenCalledTimes(3);
  stop();
  await vi.advanceTimersByTimeAsync(1400);
  expect(approvals).toHaveBeenCalledTimes(3);
});
