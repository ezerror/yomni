import { expect, test, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
  parent: { id: 1 },
  allowed: true,
}));
vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => (ipc.allowed ? ipc.parent : null) },
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => unknown) =>
      ipc.handlers.set(name, handler),
    on: vi.fn(),
  },
}));
import { registerSurfaces } from "../apps/desktop/src/main/plugin-surfaces/register-surfaces";

test("native conversation IPC retains bounded execution identity and rejects policy or non-host callers", () => {
  const updateConversation = vi.fn();
  registerSurfaces({ updateConversation } as never);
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
