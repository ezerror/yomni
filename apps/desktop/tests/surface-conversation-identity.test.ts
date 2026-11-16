import { expect, test, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
  parent: { id: 1 },
  allowed: true,
}));
vi.mock("electron", () => ({
  app: { on: vi.fn() },
  BrowserWindow: { fromWebContents: () => (ipc.allowed ? ipc.parent : null) },
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => unknown) =>
      ipc.handlers.set(name, handler),
    on: vi.fn(),
  },
}));
import { registerSurfaces } from "../src/main/plugin-surfaces/register-surfaces";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";

test("native conversation IPC retains bounded execution identity and rejects policy or non-host callers", () => {
  const updateConversation = vi.fn();
  registerSurfaces({ updateConversation, registerHostCommands() {} } as never);
  const update = ipc.handlers.get("surfaces:update-conversation")!;
  const frame = {},
    event = { sender: { mainFrame: frame }, senderFrame: frame };
  const id = "11111111-1111-4111-8111-111111111111";
  const state = {
    sessionId: "session",
    omittedMessages: 0,
    actor: { kind: "role", name: "Reviewer" },
    run: {
      startMessageId: "question",
      model: "startup-model",
      status: "running",
    },
    messages: [
      {
        id: "answer",
        role: "assistant",
        text: "Answer",
        model: "actual-model",
      },
    ],
  };
  update(event, id, state);
  expect(updateConversation).toHaveBeenCalledWith(ipc.parent, id, state);
  expect(() =>
    update(event, id, {
      ...state,
      actor: { ...state.actor, prompt: "private" },
    }),
  ).toThrow();
  expect(() =>
    update(event, id, {
      ...state,
      run: { ...state.run, model: "x".repeat(401) },
    }),
  ).toThrow();
  expect(() => update({ ...event, senderFrame: {} }, id, state)).toThrow(
    "Host renderer required",
  );
  ipc.allowed = false;
  expect(() => update(event, id, state)).toThrow("Host renderer required");
  ipc.allowed = true;
  expect(updateConversation).toHaveBeenCalledTimes(1);
});

test("guest host reads use command authorization and do not retain direct IPC entry points", async () => {
  ipc.handlers.clear();
  const lifetime = new AbortController();
  let declared = true;
  const registry = new CommandRegistry(
    () => true,
    () => [],
    () => lifetime.signal,
    (_owner, id) => declared && id === "yomni.frontend.list-models",
  );
  const listModels = vi.fn(() => ["Example model"]);
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: lifetime.signal,
  };
  registerSurfaces({
    registerHostCommands: (owner: string, commands: never[]) =>
      registry.register(owner, commands, new AbortController().signal, true),
    commandOwner: () => "example.plugin",
    assertGuestActive: () => lifetime.signal.throwIfAborted(),
    executeRegisteredHostCommand: (
      _sender: unknown,
      id: string,
      input: unknown,
    ) =>
      registry.executeBound(
        "example.plugin",
        id,
        input,
        context,
        { id: "example.view", sessionId: "s", locale: "en" },
        [id],
      ),
    listModels,
  } as never);
  expect(ipc.handlers.has("yomni.frontend.list-models")).toBe(false);
  expect(ipc.handlers.has("yomni.frontend.public")).toBe(false);
  const frame = {};
  const event = { sender: { mainFrame: frame }, senderFrame: frame };
  const execute = ipc.handlers.get("yomni.command.execute")!;
  const input = {
    id: "yomni.frontend.list-models",
    input: { args: [] },
    epoch: 0,
  };
  await expect(execute(event, input)).resolves.toEqual(["Example model"]);
  declared = false;
  await expect(execute(event, input)).rejects.toThrow();
  expect(listModels).toHaveBeenCalledTimes(1);
  declared = true;
  await expect(
    registry.executeBound(
      "example.plugin",
      input.id,
      input.input,
      context,
      { id: "example.view", sessionId: "s", locale: "en" },
      [input.id],
    ),
  ).rejects.toThrow("Guest command source");
});
