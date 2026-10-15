import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: class {},
  dialog: { showOpenDialog: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}));
import { dialog, type BrowserWindow } from "electron";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";
import { TaskService } from "../packages/plugin-host/src/tasks/task-service";
import type { PluginRuntime } from "@modera/plugin-host";
import {
  PublicCapabilityService,
  type PublicSource,
} from "../apps/desktop/src/main/public-capabilities/public-capability-service";
function fixture() {
  const commands = new CommandRegistry(() => true),
    tasks = new TaskService(),
    authority = new AbortController();
  commands.register(
    "test.worker",
    [
      {
        id: "test.worker.echo",
        title: "echo",
        inputSchema: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
        requiredPermissions: [],
        run: (input, execution) => {
          execution.task?.update({ completed: 1 });
          return { input, path: execution.context.workspacePath };
        },
      },
    ],
    authority.signal,
  );
  const window = {
    id: 1,
    isDestroyed: () => false,
    isFocused: () => true,
    webContents: { send: vi.fn() },
    once: vi.fn(),
  } as unknown as BrowserWindow;
  const signal = new AbortController().signal;
  const source: PublicSource = {
    id: "view",
    viewId: "view",
    owner: "test.worker",
    label: "test",
    signal,
    taskSignal: signal,
    visible: () => true,
    window,
    context: {
      projectId: "a",
      sessionId: "s",
      workspacePath: "/a",
      runId: "ui",
      signal,
    },
    request: { id: "test.worker.panel", sessionId: "s", locale: "zh" },
    admits: () => true,
  };
  const notify = vi.fn(async () => {});
  const service = new PublicCapabilityService(
    {
      commands,
      tasks,
      startTask: (options: Parameters<TaskService["start"]>[0]) =>
        tasks.start(options),
    } as unknown as PluginRuntime,
    notify,
    () => undefined,
  );
  return { service, source, tasks, notify, authority };
}
it("admits through the command registry before creating tasks and freezes task input", async () => {
  const { service, source, tasks } = fixture();
  await expect(
    service.call(source, "tasks.submit", {
      title: "bad",
      command: "test.worker.echo",
      input: {},
    }),
  ).rejects.toThrow("Invalid command input");
  expect(tasks.list()).toEqual([]);
  const input = { value: "original" };
  const id = (await service.call(source, "tasks.submit", {
    title: "echo",
    command: "test.worker.echo",
    input,
    notify: "never",
  })) as string;
  input.value = "mutated";
  expect(await service.call(source, "tasks.result", { id })).toEqual({
    input: { value: "original" },
    path: "/a",
  });
  expect(tasks.snapshot(id).progress).toEqual({ completed: 1 });
});
it("rejects undeclared APIs and cross-owner/project reads", async () => {
  const { service, source } = fixture();
  await expect(
    service.call({ ...source, admits: () => false }, "tasks.submit", {}),
  ).rejects.toThrow("Undeclared");
  const id = (await service.call(source, "tasks.submit", {
    title: "echo",
    command: "test.worker.echo",
    input: { value: "ok" },
    notify: "never",
  })) as string;
  await expect(
    service.call({ ...source, owner: "another" }, "tasks.result", { id }),
  ).rejects.toThrow("unavailable");
  await expect(
    service.call(
      { ...source, context: { ...source.context, projectId: "b" } },
      "tasks.result",
      { id },
    ),
  ).rejects.toThrow("unavailable");
});
it("rejects old generation results after disable and reenable", async () => {
  const { service, source } = fixture();
  const controller = new AbortController();
  const old = { ...source, taskSignal: controller.signal };
  const id = (await service.call(old, "tasks.submit", {
    title: "echo",
    command: "test.worker.echo",
    input: { value: "old" },
    notify: "never",
  })) as string;
  await service.call(old, "tasks.result", { id });
  controller.abort();
  await expect(service.call(source, "tasks.result", { id })).rejects.toThrow(
    "unavailable",
  );
});
it("deduplicates active submissions, honours notification policy, and uses the original binding", async () => {
  const { service, source, notify } = fixture();
  const request = {
    title: "echo",
    command: "test.worker.echo",
    input: { value: "ok" },
    key: "one",
    notify: "on-complete",
  };
  const [a, b] = await Promise.all([
    service.call(source, "tasks.submit", request),
    service.call(source, "tasks.submit", request),
  ]);
  expect(a).toBe(b);
  await service.call(source, "tasks.result", { id: a });
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(notify.mock.calls[0]).toMatchObject([
    "test.worker",
    "test",
    { key: `task:${a}`, target: { type: "conversation", sessionId: "s" } },
    "a",
  ]);
});
it("picker cancellation settles when authority is revoked and never grants filesystem access", async () => {
  const { service, source } = fixture();
  const controller = new AbortController();
  let complete!: (value: unknown) => void;
  vi.mocked(dialog.showOpenDialog).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }) as never,
  );
  const result = service.call(
    { ...source, signal: controller.signal },
    "picker.directory",
    {},
  );
  controller.abort();
  expect(await result).toBeNull();
  complete({ canceled: false, filePaths: ["/outside"] });
});

it("does not escape the parent command read-only policy through task submission", async () => {
  const { service, source, tasks } = fixture();
  await expect(
    service.call(
      { ...source, commandAuthority: { readOnly: true } },
      "tasks.submit",
      { title: "write", command: "test.worker.echo", input: { value: "no" } },
    ),
  ).rejects.toThrow("Read-only command");
  expect(tasks.list()).toEqual([]);
});

it("runs command tasks without a source window while rejecting window UI", async () => {
  const { service, source } = fixture();
  const background = { ...source, window: undefined, viewId: undefined };
  const id = await service.call(background, "tasks.submit", {
    title: "work",
    command: "test.worker.echo",
    input: { value: "ok" },
    scope: "project",
    notify: "never",
  });
  expect(await service.call(background, "tasks.result", { id })).toMatchObject({
    path: "/a",
  });
  await expect(
    service.call(background, "toast.show", { text: "no window" }),
  ).rejects.toThrow("Source window unavailable");
});

it("does not deduplicate different inputs into an unrelated active result", async () => {
  const { service, source } = fixture();
  const request = {
    title: "work",
    command: "test.worker.echo",
    key: "same",
    notify: "never",
  };
  const results = await Promise.allSettled([
    service.call(source, "tasks.submit", { ...request, input: { value: "a" } }),
    service.call(source, "tasks.submit", { ...request, input: { value: "b" } }),
  ]);
  expect(results[0]!.status).toBe("fulfilled");
  expect(results[1]!.status).toBe("rejected");
});
