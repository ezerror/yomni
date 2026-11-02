import { PluginRuntime } from "../../../packages/plugin-host/src/runtime";
import { expect, it, vi } from "vitest";
import { TaskService } from "../../../packages/plugin-host/src/tasks/task-service";
const binding = { projectId: "a", sessionId: "s", workspacePath: "/a" };
const options = () => ({
  owner: "test.worker",
  title: "work",
  binding,
  scope: "session" as const,
  signal: new AbortController().signal,
});
it("cancels cooperatively and rejects a late success only after cleanup settles", async () => {
  const tasks = new TaskService();
  let finish!: (value: string) => void;
  let signal!: AbortSignal;
  const id = tasks.start({
    ...options(),
    run: async (task) => {
      signal = task.signal;
      return new Promise<string>((resolve) => (finish = resolve));
    },
  });
  await Promise.resolve();
  expect(tasks.cancel(id).status).toBe("cancelling");
  expect(signal.aborted).toBe(true);
  let settled = false;
  const result = tasks.result(id).catch((e) => {
    settled = true;
    expect(e.code).toBe("TASK_CANCELLED");
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  finish("old");
  await result;
  expect(tasks.snapshot(id)).toMatchObject({
    status: "cancelled",
    resultAvailable: false,
  });
  expect(tasks.cancel(id).status).toBe("cancelled");
});
it("validates progress, coalesces updates and preserves unknown totals", async () => {
  vi.useFakeTimers();
  try {
    const changed = vi.fn(),
      tasks = new TaskService(changed);
    let finish!: () => void;
    const id = tasks.start({
      ...options(),
      run: async (task) => {
        expect(() => task.update({ completed: NaN })).toThrow();
        expect(() => task.update({ completed: 2, total: 1 })).toThrow();
        for (let i = 0; i < 100; i++) task.update({ completed: i, unit: "项" });
        await new Promise<void>((r) => (finish = r));
        return { ok: true };
      },
    });
    await Promise.resolve();
    expect(changed.mock.calls.length).toBe(2);
    expect(tasks.snapshot(id).progress).toEqual({ completed: 99, unit: "项" });
    await vi.advanceTimersByTimeAsync(100);
    expect(changed.mock.calls.length).toBe(3);
    finish();
    expect(await tasks.result(id)).toEqual({ ok: true });
    expect(tasks.snapshot(id).status).toBe("succeeded");
  } finally {
    vi.useRealTimers();
  }
});
it("keeps large results and task history until explicitly dismissed without a concurrency quota", async () => {
  const tasks = new TaskService();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ids = Array.from({ length: 64 }, (_, i) =>
    tasks.start({
      ...options(),
      run: async () => {
        await pending;
        return i;
      },
    }),
  );
  await Promise.resolve();
  expect(tasks.list().filter((item) => item.status === "running")).toHaveLength(
    64,
  );
  release();
  await Promise.all(ids.map((id) => tasks.result(id)));
  const large = "x".repeat(1048577);
  const id = tasks.start({ ...options(), run: async () => large });
  await expect(tasks.result(id)).resolves.toBe(large);
  for (let i = 0; i < 105; i++) {
    const next = tasks.start({ ...options(), run: async () => i });
    await tasks.result(next);
  }
  expect(tasks.list()).toHaveLength(170);
  await expect(tasks.result(id)).resolves.toBe(large);
  tasks.dismiss(id);
  expect(() => tasks.snapshot(id)).toThrow("RESULT_EXPIRED");
});
it("records revoked authority and releases queued legacy calls even when aborted before execution", async () => {
  const tasks = new TaskService(),
    controller = new AbortController(),
    settled = vi.fn(),
    run = vi.fn();
  const id = tasks.start({
    ...options(),
    signal: controller.signal,
    settled,
    run,
  });
  controller.abort();
  await expect(tasks.result(id)).rejects.toThrow("TASK_CANCELLED");
  expect(run).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalledOnce();
  expect(tasks.revoked(id)).toBe(true);
});
it("reset cancels active work and removes account results without accepting late completion", async () => {
  const tasks = new TaskService();
  let finish!: () => void;
  const id = tasks.start({
    ...options(),
    run: () => new Promise<void>((r) => (finish = r)),
  });
  await Promise.resolve();
  tasks.reset();
  finish();
  await Promise.resolve();
  await Promise.resolve();
  expect(tasks.list()).toEqual([]);
  expect(() => tasks.snapshot(id)).toThrow("RESULT_EXPIRED");
});

it("invalidates completed results and active keys when their data binding is revoked", async () => {
  const tasks = new TaskService();
  const id = tasks.start({ ...options(), run: async () => "old" });
  await tasks.result(id);
  tasks.invalidate(id);
  expect(() => tasks.snapshot(id)).toThrow("RESULT_EXPIRED");
  let finish!: () => void;
  const active = tasks.start({
    ...options(),
    run: () => new Promise<void>((r) => (finish = r)),
  });
  await Promise.resolve();
  tasks.invalidate(active);
  expect(tasks.revoked(active)).toBe(true);
  finish();
  await expect(tasks.result(active)).rejects.toThrow("RESULT_EXPIRED");
});

it("registers command tasks in existing scope bookkeeping and rejects old results after reenable", async () => {
  let enabled = true;
  const owner = "test.worker";
  const runtime = new PluginRuntime(
    [],
    () => enabled,
    async () => "storage",
  );
  runtime.add({
    manifest: {
      declarations: {},
      apiVersion: 1,
      id: owner,
      name: "Worker",
      version: "1",
      main: "index.cjs",
      permissions: [],
    },
    load: async () => ({ activate: async () => ({}) }),
  });
  await runtime.reconcile(new Set([owner]));
  const completed = runtime.startTask({
    ...options(),
    run: async () => "completed-old",
  });
  await runtime.tasks.result(completed);
  let finish!: (value: string) => void;
  const old = runtime.startTask({
    ...options(),
    run: () => new Promise<string>((resolve) => (finish = resolve)),
  });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  enabled = false;
  const stopped = runtime.reconcile(new Set([owner]));
  let stopFinished = false;
  void stopped.then(() => {
    stopFinished = true;
  });
  await vi.waitFor(() =>
    expect(runtime.tasks.snapshot(old).status).toBe("cancelling"),
  );
  expect(stopFinished).toBe(false);
  finish("late-old");
  await stopped;
  expect(runtime.tasks.snapshot(old).status).toBe("cancelled");
  expect(runtime.tasks.revoked(old)).toBe(true);
  expect(() => runtime.tasks.snapshot(completed)).toThrow("RESULT_EXPIRED");
  enabled = true;
  await runtime.reconcile(new Set([owner]));
  const current = runtime.startTask({ ...options(), run: async () => "new" });
  expect(await runtime.tasks.result(current)).toBe("new");
  await expect(runtime.tasks.result(old)).rejects.toThrow("RESULT_EXPIRED");
  await runtime.close();
});

it("rejects a completed result if its authority is revoked before returning", async () => {
  const tasks = new TaskService();
  const authority = new AbortController();
  const id = tasks.start({
    ...options(),
    signal: authority.signal,
    run: async () => "old",
  });
  await tasks.result(id);
  const result = tasks.result(id);
  authority.abort();
  await expect(result).rejects.toThrow("RESULT_EXPIRED");
});

it.each(["dismiss", "reset"] as const)(
  "rejects a result removed by %s during the read",
  async (operation) => {
    const tasks = new TaskService();
    const id = tasks.start({ ...options(), run: async () => "old" });
    await tasks.result(id);
    const result = tasks.result(id);
    if (operation === "dismiss") tasks.dismiss(id);
    else tasks.reset();
    await expect(result).rejects.toThrow("RESULT_EXPIRED");
  },
);
