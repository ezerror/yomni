import { afterEach, expect, it, vi } from "vitest";
import type { PluginFinalizationLease } from "@anypal/contracts";
import {
  ResourceDrainTimeoutError,
  ResourceLifetime,
} from "@anypal/plugin-host";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

it("quiesces ordinary work without releasing subscriptions or finalization authority", async () => {
  const root = new ResourceLifetime();
  const child = root.fork();
  const release = vi.fn();
  child.defer(release);
  root.quiesce();
  expect(root.phase).toBe("quiescing");
  expect(child.signal.aborted).toBe(true);
  expect(root.revokedSignal.aborted).toBe(false);
  expect(child.revokedSignal.aborted).toBe(false);
  expect(release).not.toHaveBeenCalled();
  expect(() => root.fork()).toThrow();
  expect(() => child.defer(release)).toThrow();
  expect(() => root.finalize(release)).toThrow();
  await root.dispose();
  expect(release).toHaveBeenCalledOnce();
  expect(root.phase).toBe("disposed");
  expect(child.revokedSignal.aborted).toBe(true);
});

it("drains sibling writers and projections concurrently before either subscription is released", async () => {
  const root = new ResourceLifetime();
  const writer = root.fork();
  const projection = root.fork();
  const enteredWriter = gate();
  const enteredProjection = gate();
  const finish = gate();
  const terminal = gate();
  const observed: string[] = [];
  let subscribed = true;
  projection.defer(() => {
    subscribed = false;
    observed.push("release-projection");
  });
  writer.defer(() => {
    observed.push("release-writer");
  });
  writer.finalize(async (lease) => {
    enteredWriter.resolve();
    await finish.promise;
    lease.assertActive();
    expect(subscribed).toBe(true);
    observed.push("terminal");
    terminal.resolve();
  });
  projection.finalize(async (lease) => {
    enteredProjection.resolve();
    await terminal.promise;
    lease.assertActive();
    expect(subscribed).toBe(true);
    observed.push("barrier");
  });
  // A work cancellation listener may request cleanup, but must join the tree's drain barrier.
  projection.signal.addEventListener("abort", () => {
    void projection.dispose();
  });
  const disposed = root.dispose();
  expect(root.dispose()).toBe(disposed);
  await Promise.all([enteredWriter.promise, enteredProjection.promise]);
  expect(subscribed).toBe(true);
  finish.resolve();
  await disposed;
  expect(observed.indexOf("terminal")).toBeLessThan(
    observed.indexOf("barrier"),
  );
  expect(observed.indexOf("barrier")).toBeLessThan(
    observed.indexOf("release-projection"),
  );
  expect(observed.indexOf("barrier")).toBeLessThan(
    observed.indexOf("release-writer"),
  );
});

it("shares drain work and preserves subscriptions until dispose is explicitly requested", async () => {
  const root = new ResourceLifetime();
  const finish = gate();
  const entered = gate();
  const release = vi.fn();
  root.defer(release);
  root.finalize(async () => {
    entered.resolve();
    await finish.promise;
  });
  const draining = root.drain({ timeoutMs: 100 });
  expect(root.drain()).toBe(draining);
  await entered.promise;
  finish.resolve();
  await draining;
  expect(root.revokedSignal.aborted).toBe(false);
  expect(release).not.toHaveBeenCalled();
  await root.dispose();
  expect(release).toHaveBeenCalledOnce();
});

it("retains independently owned projections until the affected graph's drain barrier releases", async () => {
  const graphDrained = gate();
  const projectionFinalized = gate();
  const root = new ResourceLifetime(undefined, {
    awaitDisposal: () => graphDrained.promise,
  });
  const child = root.fork();
  const release = vi.fn();
  root.defer(release);
  child.defer(release);
  root.finalize(() => {
    projectionFinalized.resolve();
  });
  root.signal.addEventListener("abort", () => {
    void root.dispose();
  });
  root.quiesce();
  await projectionFinalized.promise;
  await root.drain();
  expect(release).not.toHaveBeenCalled();
  expect(root.revokedSignal.aborted).toBe(false);
  graphDrained.resolve();
  await root.dispose();
  expect(release).toHaveBeenCalledTimes(2);
});

it("binds finalization authority to the owner runner and expires each completed lease", async () => {
  const invoked = vi.fn();
  const runner = <T>(lease: PluginFinalizationLease, callback: () => T): T => {
    invoked(lease);
    lease.assertActive();
    return callback();
  };
  const root = new ResourceLifetime(undefined, { runFinalizer: runner });
  const child = root.fork();
  const leases: PluginFinalizationLease[] = [];
  root.finalize((lease) => {
    leases.push(lease);
  });
  child.finalize((lease) => {
    leases.push(lease);
  });
  await root.drain();
  expect(invoked).toHaveBeenCalledTimes(2);
  expect(new Set(leases.map((lease) => lease.generation))).toEqual(
    new Set([root.generation, child.generation]),
  );
  for (const lease of leases) {
    expect(lease.signal.aborted).toBe(true);
    expect(() => lease.assertActive()).toThrow();
  }
  const replacement = new ResourceLifetime();
  expect(replacement.generation).not.toBe(root.generation);
  await root.dispose();
  await replacement.dispose();
});

it("revokes a timed out generation and rejects late publication while still releasing all resources", async () => {
  vi.useFakeTimers();
  const root = new ResourceLifetime();
  const writer = root.fork();
  const other = root.fork();
  const started = gate();
  const finish = gate();
  const release = vi.fn();
  let lease!: PluginFinalizationLease;
  let latePublication = false;
  writer.defer(release);
  other.defer(release);
  writer.finalize(async (closing) => {
    lease = closing;
    started.resolve();
    await finish.promise;
    closing.assertActive();
    latePublication = true;
  });
  const draining = root.drain({ timeoutMs: 20 });
  const rejectedDrain = expect(draining).rejects.toThrow(
    "Resource finalization failed",
  );
  await started.promise;
  await vi.advanceTimersByTimeAsync(20);
  await rejectedDrain;
  expect(root.revokedSignal.reason).toBeInstanceOf(ResourceDrainTimeoutError);
  expect(lease.signal.aborted).toBe(true);
  expect(other.revokedSignal.aborted).toBe(true);
  await expect(root.dispose()).rejects.toThrow("Resource cleanup failed");
  finish.resolve();
  await Promise.resolve();
  expect(latePublication).toBe(false);
  expect(release).toHaveBeenCalledTimes(2);
  expect(root.phase).toBe("disposed");
});

it("treats an external abort as immediate revocation rather than granting a new closing lease", async () => {
  const external = new AbortController();
  const root = new ResourceLifetime();
  const branch = root.fork(external.signal);
  const sibling = root.fork();
  const finalizer = vi.fn();
  const release = vi.fn();
  branch.finalize(finalizer);
  branch.defer(release);
  const reason = new Error("permission withdrawn");
  external.abort(reason);
  expect(branch.signal.reason).toBe(reason);
  expect(branch.revokedSignal.reason).toBe(reason);
  await branch.dispose();
  expect(finalizer).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(sibling.signal.aborted).toBe(false);
  expect(root.signal.aborted).toBe(false);
  await root.dispose();
});

it("starts with both authorities revoked when its external signal is already aborted", async () => {
  const reason = new Error("owner already closed");
  const root = new ResourceLifetime(AbortSignal.abort(reason));
  expect(root.signal.reason).toBe(reason);
  expect(root.revokedSignal.reason).toBe(reason);
  expect(() => root.fork()).toThrow(reason);
  await root.dispose();
  expect(root.phase).toBe("disposed");
});

it("interrupts an already running finalizer immediately when authority is explicitly revoked", async () => {
  const root = new ResourceLifetime();
  const entered = gate();
  root.finalize(async (lease) => {
    entered.resolve();
    await new Promise<void>((resolve) => {
      lease.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    lease.assertActive();
  });
  const draining = root.drain();
  const rejectedDrain = expect(draining).rejects.toThrow(
    "Resource finalization failed",
  );
  await entered.promise;
  root.revoke(new Error("withdrawn"));
  await rejectedDrain;
  await expect(root.dispose()).rejects.toThrow("Resource cleanup failed");
});

it("collects finalization and cleanup failures without skipping sibling or parent cleanup", async () => {
  const root = new ResourceLifetime();
  const first = root.fork();
  const second = root.fork();
  const cleaned: string[] = [];
  first.finalize(() => {
    throw new Error("write failed");
  });
  second.finalize(() => {
    cleaned.push("other-finalizer");
  });
  first.defer(() => {
    cleaned.push("first");
    throw new Error("close failed");
  });
  second.defer(() => {
    cleaned.push("second");
  });
  root.defer(() => {
    cleaned.push("parent");
  });
  const pending = root.dispose();
  const error = await pending.catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(AggregateError);
  expect(cleaned).toEqual(["other-finalizer", "first", "second", "parent"]);
  expect(root.dispose()).toBe(pending);
  expect(root.phase).toBe("disposed");
});

it("does not execute a withdrawn finalizer and rejects invalid drain deadlines without closing work", async () => {
  const root = new ResourceLifetime();
  const finalizer = vi.fn();
  root.finalize(finalizer)();
  expect(() => root.drain({ timeoutMs: Infinity })).toThrow(RangeError);
  expect(root.signal.aborted).toBe(false);
  await root.dispose();
  expect(finalizer).not.toHaveBeenCalled();
});
