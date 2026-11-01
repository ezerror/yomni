import { beforeEach, expect, it, vi } from "vitest";
import type { PluginService } from "../src/main/plugins/plugin-service";
import type { ProjectAccess as ProjectService } from "../src/main/projects/project-client";
import type { ConversationService } from "../src/main/services/conversation-service";
import type { ApprovalService } from "../src/main/tools/approval-service";
import type { ToolExecutor } from "@anypal/agent-host";

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";

const sessionId = "11111111-1111-4111-8111-111111111111";
const request = { id: "map", projectId: "p", sessionId, locale: "en" };
let descriptor: Record<string, unknown>;
let conversation: Record<string, unknown> | null;
const uiRequest = vi.fn(async (_request: unknown, _context: unknown) => ({
  title: "map",
}));
beforeEach(() => {
  descriptor = {
    id: "map",
    owner: "plugin",
    slot: "pal.ui.workbench",
    hostRenderer: "map",
    workbench: { title: "Map" },
    requiredPermissions: ["pal.history.read"],
    conversationView: { title: "Map" },
  };
  conversation = { id: sessionId, projectId: "p", messages: [] };
  uiRequest.mockClear();
});
function route() {
  return registerPluginUiIpc(
    {
      uiList: () => [descriptor],
      uiRequest,
      onUiChanged: vi.fn(),
    } as unknown as PluginService,
    {
      get: (id: string) => ({ id }),
      workspacePath: () => undefined,
      ensureWorkspace: async () => "workspace",
    } as unknown as ProjectService,
    {
      get: async () => conversation,
      workspaceSession: async () => sessionId,
    } as unknown as ConversationService,
    {} as ApprovalService,
    {} as ToolExecutor,
  );
}
it("binds a registered native view to the real project/session and supports drafts", async () => {
  await route()(request);
  expect(uiRequest.mock.calls[0]?.[1]).toMatchObject({
    projectId: "p",
    sessionId,
  });
  await route()({ ...request, sessionId: "" });
  expect(uiRequest.mock.calls[1]?.[1]).toMatchObject({
    projectId: "p",
    sessionId: "",
  });
  await route()({ id: "map", sessionId, locale: "en" });
  expect(uiRequest).toHaveBeenCalledTimes(3);
});
it("rejects cross-project, deleted and nonexistent conversation bindings", async () => {
  for (const record of [
    { id: sessionId, projectId: "other" },
    { id: sessionId, projectId: "p", deletedAt: "now" },
    null,
  ]) {
    conversation = record;
    await expect(route()(request)).rejects.toThrow("Conversation unavailable");
  }
  expect(uiRequest).not.toHaveBeenCalled();
});
it("does not grant ordinary workbenches or tool-bound requests native view access", async () => {
  delete descriptor.conversationView;
  await expect(route()(request)).rejects.toThrow("Invalid project workbench");
  await expect(route()({ id: "map", sessionId, locale: "en" })).rejects.toThrow(
    "Invalid task conversation",
  );
  descriptor.conversationView = { title: "Map" };
  await expect(route()({ ...request, toolCallId: "call" })).rejects.toThrow();
  expect(uiRequest).not.toHaveBeenCalled();
});
