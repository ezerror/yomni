import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ BrowserWindow: class {} }));
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { TaskService } from "../packages/plugin-host/src/tasks/task-service";

function fixture() {
  const tasks = new TaskService();
  const account = new AbortController();
  const service = {
    runtime: { tasks },
    publicCapabilities: { accountSignal: account.signal },
  };
  const result = (id: string) =>
    PluginService.prototype.taskResult.call(service as never, id);
  return { tasks, account, result };
}

it("rechecks authority at the host result boundary after the ledger returns", async () => {
  const { tasks, result } = fixture();
  const authority = new AbortController();
  const id = tasks.start({
    owner: "test.worker",
    title: "Work",
    binding: { projectId: "p" },
    scope: "project",
    signal: authority.signal,
    run: async () => "old",
  });
  await tasks.result(id);
  const read = tasks.result.bind(tasks);
  // Revoke after the ledger's own check but before the host response resumes.
  vi.spyOn(tasks, "result").mockImplementationOnce(async (taskId) => {
    const value = await read(taskId);
    authority.abort();
    return value;
  });
  await expect(result(id)).rejects.toThrow("Task unavailable");
});

it("ends the old account's host wait without waiting for task cleanup", async () => {
  const { tasks, account, result } = fixture();
  let finish!: (value: string) => void;
  const id = tasks.start({
    owner: "test.worker",
    title: "Work",
    binding: { projectId: "p" },
    scope: "project",
    signal: new AbortController().signal,
    run: () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  });
  await Promise.resolve();
  const waiting = result(id);
  const rejected = expect(waiting).rejects.toThrow("Account changed");
  account.abort(new Error("Account changed"));
  try {
    await rejected;
  } finally {
    finish("late");
  }
  await tasks.result(id);
});
