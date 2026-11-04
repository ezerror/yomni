import { expect, it, vi } from "vitest";
import { createLatestRefresh } from "../src/latest-refresh";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  return { promise, resolve, reject };
}

it("returns a rejecting Promise for a synchronous read failure and allows the next refresh", async () => {
  const failure = new Error("Service unavailable");
  const run = vi
    .fn<() => Promise<void>>()
    .mockImplementationOnce(() => {
      throw failure;
    })
    .mockResolvedValue(undefined);
  const refresh = createLatestRefresh(run);
  const first = refresh.refresh();
  expect(first).toBeInstanceOf(Promise);
  await expect(first).rejects.toBe(failure);
  expect(refresh.pending).toBe(false);
  await refresh.refresh();
  expect(run).toHaveBeenCalledTimes(2);
});

it("shares one pending pass, discards stale results, and makes all waiters await the latest read", async () => {
  const first = deferred<string>(),
    second = deferred<string>();
  const load = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const commit = vi.fn();
  const refresh = createLatestRefresh(async (current) => {
    const result = await load();
    if (current()) commit(result);
  });
  const initial = refresh.refresh();
  const latest = refresh.refresh();
  for (let change = 0; change < 30; change++)
    expect(refresh.refresh()).toBe(initial);
  expect(load).toHaveBeenCalledTimes(1);
  let finished = false;
  void latest.then(() => {
    finished = true;
  });
  first.resolve("stale");
  await first.promise;
  await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(2);
  expect(commit).not.toHaveBeenCalled();
  expect(finished).toBe(false);
  second.resolve("latest");
  await initial;
  expect(commit).toHaveBeenCalledExactlyOnceWith("latest");
  expect(finished).toBe(true);
  expect(refresh.pending).toBe(false);
  load.mockResolvedValueOnce("fresh explicit read");
  await refresh.refresh();
  expect(load).toHaveBeenCalledTimes(3);
  expect(commit).toHaveBeenLastCalledWith("fresh explicit read");
});

it("invalidates guards during asynchronous apply and starts no follow-up after disposal", async () => {
  const applying = deferred<void>();
  const commit = vi.fn();
  let current!: () => boolean;
  const run = vi.fn(async (isCurrent: () => boolean) => {
    current = isCurrent;
    await applying.promise;
    if (isCurrent()) commit();
  });
  const refresh = createLatestRefresh(run);
  const done = refresh.refresh();
  expect(current()).toBe(true);
  refresh.refresh();
  expect(current()).toBe(false);
  refresh.dispose();
  applying.resolve();
  await done;
  await refresh.refresh();
  expect(run).toHaveBeenCalledTimes(1);
  expect(commit).not.toHaveBeenCalled();
});

it("does not cache failures or retry without an invalidation and keeps scopes independent", async () => {
  const old = deferred<void>();
  const failure = new Error("read failed");
  const run = vi
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockRejectedValueOnce(failure)
    .mockResolvedValue(undefined);
  const first = createLatestRefresh(run),
    second = createLatestRefresh(async () => {});
  const pending = first.refresh();
  await second.refresh();
  expect(first.pending).toBe(true);
  first.refresh();
  old.reject(new Error("superseded"));
  await expect(pending).rejects.toBe(failure);
  expect(run).toHaveBeenCalledTimes(2);
  await first.refresh();
  expect(run).toHaveBeenCalledTimes(3);
});
