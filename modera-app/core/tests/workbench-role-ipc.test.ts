import { EventEmitter } from "node:events";
import { beforeEach, expect, test, vi } from "vitest";
import type { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import type { ProjectService } from "../apps/desktop/src/main/projects/project-service";
import type { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import type { ApprovalService } from "../apps/desktop/src/main/tools/approval-service";
import type { ToolExecutor } from "@modera/agent-host";

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>());
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => any) =>
      handlers.set(name, handler),
  },
  BrowserWindow: {
    getAllWindows: () => [],
    fromWebContents: (sender: { trusted: boolean }) =>
      sender.trusted ? {} : null,
  },
}));
import { registerPluginUiIpc } from "../apps/desktop/src/main/ipc/register-plugin-ui-ipc";

const request = {
  id: "example.canvas.home",
  projectId: "p",
  sessionId: "",
  locale: "en",
};
const input = {
  workspaceKey: "canvas",
  roleId: "worker",
  content: "Implement",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium",
  },
};
const receipt = { sessionId: "native", runId: "run", messageId: "question" };
beforeEach(() => handlers.clear());
function setup() {
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    trusted: true,
    mainFrame: {},
  });
  const event = { sender, senderFrame: sender.mainFrame };
  const catalog = vi.fn(async () => [
    { id: "worker", name: "Worker", description: "Implementation" },
  ]);
  const start = vi.fn(
    async (
      _request: unknown,
      _input: unknown,
      _context: { signal: AbortSignal },
    ) => receipt,
  );
  const descriptor = {
    id: request.id,
    slot: "pal.ui.workbench",
    frontend: "home",
    conversationView: { placement: "workbench", roleTasks: true },
  };
  registerPluginUiIpc(
    {
      uiList: () => [descriptor],
      roleTaskCatalog: catalog,
      startRoleTask: start,
      onUiChanged: vi.fn(),
    } as unknown as PluginService,
    {
      get: (id: string) => {
        if (id !== "p") throw Error("Unknown project");
        return { id };
      },
    } as unknown as ProjectService,
    {} as ConversationService,
    {} as ApprovalService,
    {} as ToolExecutor,
  );
  const invoke = async (name: string, value: unknown, selectedEvent = event) =>
    handlers.get(name)!(selectedEvent, value);
  return { sender, event, catalog, start, descriptor, invoke };
}

test("role IPC binds a project-scoped fresh request and passes only the native task input", async () => {
  const f = setup();
  expect(await f.invoke("plugins:role-task-catalog", request)).toHaveLength(1);
  expect(await f.invoke("plugins:role-task-start", { request, input })).toEqual(
    receipt,
  );
  expect(f.start).toHaveBeenCalledWith(
    request,
    input,
    expect.objectContaining({
      projectId: "p",
      sessionId: "",
      runId: "user-interface",
    }),
  );
  expect(f.sender.listenerCount("destroyed")).toBe(0);
});

test("role IPC rejects guest frames, unregistered scopes and existing sessions", async () => {
  const f = setup();
  await expect(
    f.invoke("plugins:role-task-catalog", request, {
      ...f.event,
      senderFrame: {},
    }),
  ).rejects.toThrow("Host renderer");
  f.sender.trusted = false;
  await expect(
    f.invoke("plugins:role-task-start", { request, input }),
  ).rejects.toThrow("Host renderer");
  f.sender.trusted = true;
  await expect(
    f.invoke("plugins:role-task-catalog", { ...request, projectId: "other" }),
  ).rejects.toThrow("Unknown project");
  await expect(
    f.invoke("plugins:role-task-catalog", {
      ...request,
      sessionId: "11111111-1111-4111-8111-111111111111",
    }),
  ).rejects.toThrow("fresh");
  f.descriptor.conversationView.roleTasks = false;
  await expect(
    f.invoke("plugins:role-task-start", { request, input }),
  ).rejects.toThrow("unavailable");
  expect(f.start).not.toHaveBeenCalled();
});

test("role IPC serializes startup per host and aborts on host destruction", async () => {
  const f = setup();
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.start.mockImplementation(async (_request, _input, context) => {
    entered();
    await new Promise<void>((_resolve, reject) =>
      context.signal.addEventListener(
        "abort",
        () => reject(context.signal.reason),
        { once: true },
      ),
    );
    return receipt;
  });
  const operation = f.invoke("plugins:role-task-start", { request, input });
  const rejected = expect(operation).rejects.toThrow("closed");
  await started;
  await expect(
    f.invoke("plugins:role-task-start", { request, input }),
  ).rejects.toThrow("already pending");
  f.sender.emit("destroyed");
  await rejected;
  expect(f.sender.listenerCount("destroyed")).toBe(0);
  f.start.mockResolvedValue(receipt);
  expect(await f.invoke("plugins:role-task-start", { request, input })).toEqual(
    receipt,
  );
});
