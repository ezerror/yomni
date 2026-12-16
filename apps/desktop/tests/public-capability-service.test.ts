import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: class {},
  dialog: { showOpenDialog: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}));
import { dialog, type BrowserWindow } from "electron";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { TaskService } from "../../../packages/plugin-host/src/tasks/task-service";
import type { PluginRuntime } from "@yomni/plugin-host";
import {
  PUBLIC_COMMAND_DEFINITIONS,
  publicCommandId,
  publicCommandOperation,
} from "@yomni/contracts";
import {
  PublicCapabilityService,
  type PublicSource,
} from "../src/main/public-capabilities/public-capability-service";
function fixture(
  _unused?: undefined,
  mayCall: (owner: string, id: string) => boolean = () => true,
) {
  const commands = new CommandRegistry(
      () => true,
      undefined,
      undefined,
      mayCall,
    ),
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
  const window = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    isFocused: () => true,
    webContents: { send: vi.fn() },
  }) as unknown as BrowserWindow;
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
  const service = new PublicCapabilityService({
    commands,
    tasks,
    startTask: (options: Parameters<TaskService["start"]>[0]) =>
      tasks.start(options),
  } as unknown as PluginRuntime);
  return { service, source, tasks, authority, commands };
}
it("re-presents a pending dialog when its own native window regains focus", async () => {
  const { service, source } = fixture();
  const window = source.window!;
  let focused = false;
  const origin = { ...source, visible: () => focused };
  delete origin.viewId;
  const seen: string[][] = [];
  const unsubscribe = service.subscribe(window, () =>
    seen.push(service.list(window).map((item) => item.kind)),
  );
  const pending = service.call(origin, "dialog.confirm", {
    title: "Stop and close?",
  });
  expect(seen).toEqual([[]]);
  focused = true;
  window.emit("focus");
  expect(seen).toEqual([[], ["confirm"]]);
  const [item] = service.list(window);
  service.respond(window, item!.id, null);
  await expect(pending).resolves.toBe(false);
  expect(seen).toEqual([[], ["confirm"], []]);
  window.emit("focus");
  expect(seen).toHaveLength(3);
  unsubscribe();
  window.emit("closed");
  expect(window.listenerCount("focus")).toBe(0);
});

it("does not bring back a revoked dialog on focus or notify another window", async () => {
  const { service, source } = fixture();
  const window = source.window!;
  const other = Object.assign(new EventEmitter(), {
    id: window.id + 1,
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  }) as unknown as BrowserWindow;
  const refresh = vi.fn();
  const outside = vi.fn();
  service.subscribe(window, refresh);
  service.subscribe(other, outside);
  const controller = new AbortController();
  const pending = service.call(
    { ...source, signal: controller.signal },
    "dialog.confirm",
    { title: "Close?" },
  );
  other.emit("focus");
  expect(outside).not.toHaveBeenCalled();
  controller.abort();
  await expect(pending).resolves.toBe(false);
  refresh.mockClear();
  window.emit("focus");
  expect(refresh).not.toHaveBeenCalled();
  expect(outside).not.toHaveBeenCalled();
});

it("presents interactions without declarations while isolating plugins and individual views", async () => {
  const { service, source, commands, authority } = fixture(
    undefined,
    (owner, id) => id.startsWith(owner + "."),
  );
  const own = { ...source, viewId: source.request.id };
  const otherView = { ...own, viewId: "test.worker.other" };
  const otherPlugin = { ...own, owner: "other.plugin" };
  const show = (selected: PublicSource) =>
    service.call(selected, "message.show", {
      text: selected.viewId!,
      actions: [
        {
          id: "echo",
          title: "Echo",
          command: "test.worker.echo",
          input: { value: "ok" },
        },
      ],
    });
  const ownId = await show(own);
  const otherViewId = await show(otherView);
  const otherPluginId = await show(otherPlugin);
  commands.register(
    "yomni.host.interactions",
    PUBLIC_COMMAND_DEFINITIONS.map((definition) => ({
      ...definition,
      run: (input, execution) =>
        service.call(
          {
            ...own,
            owner: execution.callers!.at(-1)!,
            viewId: execution.request.id,
            context: execution.context,
            signal: execution.context.signal,
            admits: () => false,
          },
          publicCommandOperation(definition.id),
          input,
        ),
    })),
    authority.signal,
    true,
  );
  const execute = (operation: string, input: unknown = {}) => {
    const id = publicCommandId(operation);
    return commands.executeBound(
      own.owner,
      id,
      input,
      own.context,
      own.request,
      [id],
    );
  };
  const list = () => execute("interaction.list");
  await expect(list()).resolves.toMatchObject([{ id: ownId }]);
  expect(await list()).toHaveLength(1);
  for (const id of [otherViewId, otherPluginId]) {
    await expect(
      execute("interaction.respond", { id, value: null }),
    ).rejects.toThrow("Interaction unavailable");
    await expect(
      execute("interaction.action", { id, action: "echo" }),
    ).rejects.toThrow("Interaction unavailable");
  }
  await expect(
    execute("interaction.action", { id: ownId, action: "echo" }),
  ).resolves.toBeNull();
  await expect(
    execute("interaction.respond", { id: ownId, value: null }),
  ).resolves.toBeNull();
  await expect(list()).resolves.toEqual([]);
  for (const selected of [otherView, otherPlugin])
    expect(await service.call(selected, "interaction.list", {})).toHaveLength(
      1,
    );
  await expect(
    service.call({ ...own, admits: () => false }, "toast.show", { text: "no" }),
  ).rejects.toThrow("Undeclared host capability");
});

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
it("deduplicates active submissions, preserves notification presentation metadata, and uses the original binding", async () => {
  const { service, source, tasks } = fixture();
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
  expect(tasks.snapshot(a as string)).toMatchObject({
    binding: { projectId: "a", sessionId: "s" },
    presentation: { ownerLabel: "test", locale: "zh", notify: "on-complete" },
  });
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

it("inherits a message creator's read-only policy when a button is clicked", async () => {
  const { service, source } = fixture();
  const id = await service.call(
    { ...source, commandAuthority: { readOnly: true } },
    "message.show",
    {
      text: "Review",
      actions: [
        {
          id: "write",
          title: "Write",
          command: "test.worker.echo",
          input: { value: "no" },
        },
      ],
    },
  );
  await expect(
    service.action(source.window!, id as string, "write"),
  ).rejects.toThrow("Read-only command");
});

it("inherits the permission budget across a cross-plugin message action", async () => {
  const { service, source, commands, authority } = fixture();
  const write = vi.fn();
  commands.register(
    "test.provider",
    [
      {
        id: "test.provider.write",
        title: "Write",
        visibility: "public",
        inputSchema: { type: "object" },
        requiredPermissions: ["yomni.fs.write"],
        run: write,
      },
    ],
    authority.signal,
  );
  const id = await service.call(
    { ...source, commandAuthority: { permissionBudget: ["yomni.fs.read"] } },
    "message.show",
    {
      text: "Review",
      actions: [
        {
          id: "write",
          title: "Write",
          command: "test.provider.write",
          input: {},
        },
      ],
    },
  );
  await expect(
    service.action(source.window!, id as string, "write"),
  ).rejects.toThrow("Nested command exceeds caller permissions");
  expect(write).not.toHaveBeenCalled();
});

it("preserves the original caller chain and resource for an admitted host action", async () => {
  const { service, source, commands, authority } = fixture();
  const run = vi.fn(
    async (
      _input: unknown,
      _execution: import("@yomni/contracts").PluginCommandExecution,
    ) => undefined,
  );
  commands.register(
    "yomni.fs",
    [
      {
        id: "yomni.fs.write",
        title: "Write",
        visibility: "public",
        inputSchema: { type: "object" },
        requiredPermissions: ["yomni.fs.write"],
        run,
      },
    ],
    authority.signal,
    true,
  );
  const originRequest = { ...source.request, resource: "original.txt" };
  const id = await service.call(
    {
      ...source,
      commandAuthority: {
        permissionBudget: ["yomni.fs.write"],
        callers: ["test.origin"],
        originRequest,
      },
    },
    "message.show",
    {
      text: "Review",
      actions: [
        { id: "write", title: "Write", command: "yomni.fs.write", input: {} },
      ],
    },
  );
  await service.action(source.window!, id as string, "write");
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0]?.[1]).toMatchObject({
    callers: ["test.origin", source.owner],
    originRequest,
  });
});

it("cancels an in-flight message action when its source closes", async () => {
  const { service, source, commands, authority } = fixture();
  let finish!: () => void;
  commands.register(
    "test.worker",
    [
      {
        id: "test.worker.slow",
        title: "Slow",
        inputSchema: { type: "object" },
        requiredPermissions: [],
        run: () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      },
    ],
    authority.signal,
  );
  const view = new AbortController();
  const id = await service.call(
    { ...source, signal: view.signal },
    "message.show",
    {
      text: "Work",
      actions: [
        { id: "go", title: "Go", command: "test.worker.slow", input: {} },
      ],
    },
  );
  const result = service.action(source.window!, id as string, "go");
  const rejected = expect(result).rejects.toThrow("View closed");
  view.abort(new Error("View closed"));
  try {
    await rejected;
  } finally {
    finish();
  }
});

it.each(["session", "project"] as const)(
  "closes the source wait without cancelling its %s task",
  async (scope) => {
    const { service, source, commands, authority, tasks } = fixture();
    let finish!: (value: string) => void;
    commands.register(
      "test.worker",
      [
        {
          id: "test.worker.slow",
          title: "Slow",
          inputSchema: { type: "object" },
          requiredPermissions: [],
          run: () =>
            new Promise<string>((resolve) => {
              finish = resolve;
            }),
        },
      ],
      authority.signal,
    );
    const view = new AbortController();
    const old = { ...source, signal: view.signal };
    const id = (await service.call(old, "tasks.submit", {
      title: "Slow",
      command: "test.worker.slow",
      input: {},
      scope,
      notify: "never",
    })) as string;
    let error: unknown;
    const waiting = service
      .call(old, "tasks.result", { id })
      .catch((reason) => {
        error = reason;
      });
    view.abort(new Error("View closed"));
    try {
      await vi.waitFor(() => expect(error).toEqual(new Error("View closed")));
      expect(tasks.snapshot(id).status).toBe("running");
    } finally {
      finish("kept result");
      await waiting;
    }
    expect(
      await service.call(
        { ...source, id: "new-view", viewId: "new-view" },
        "tasks.result",
        { id },
      ),
    ).toBe("kept result");
  },
);
