import { beforeEach, expect, it, vi } from "vitest";
import type { PluginService } from "../src/main/plugins/plugin-service";
import type { ProjectAccess as ProjectService } from "../../../tools/test-fixtures/project-client";
import type { ConversationService } from "../src/main/services/conversation-service";
import type { ToolApprovalClient } from "../../../tools/test-fixtures/desktop-tools-client";
import type { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
type ToolPresentationClient = Pick<AgentToolsClient, "view">;

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";

const sessionId = "11111111-1111-4111-8111-111111111111";
const request = { id: "map", projectId: "p", sessionId, locale: "en" };
let descriptor: Record<string, unknown>;
const scopeContext = vi.fn(
  async (input: { projectId?: string; sessionId?: string }) => ({
    ...input,
    source: "session" as const,
  }),
);
const uiRequest = vi.fn(async (_request: unknown, _context: unknown) => ({
  title: "map",
}));
beforeEach(() => {
  descriptor = {
    id: "map",
    owner: "plugin",
    slot: "yomni.ui.workbench",
    hostRenderer: "map",
    workbench: { title: "Map" },
    requiredPermissions: ["yomni.history.read"],
    conversationView: { title: "Map" },
  };
  scopeContext.mockReset();
  scopeContext.mockImplementation(async (input) => ({
    ...input,
    source: "session" as const,
  }));
  uiRequest.mockClear();
});
function route() {
  return registerPluginUiIpc(
    {
      uiList: () => [descriptor],
      uiRequest,
      onUiChanged: vi.fn(),
    } as unknown as PluginService,
    {} as ToolPresentationClient,
    undefined,
    undefined,
    { context: scopeContext },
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
it("propagates an unavailable data scope from its ordinary provider before rendering", async () => {
  scopeContext.mockRejectedValueOnce(new Error("Conversation unavailable"));
  await expect(route()(request)).rejects.toThrow("Conversation unavailable");
  expect(scopeContext).toHaveBeenCalledTimes(1);
  expect(scopeContext.mock.calls[0]?.[0]).toEqual({ projectId: "p", sessionId });
  expect(uiRequest).not.toHaveBeenCalled();
});
it("renders ordinary declared views without a project and keeps tool presentation in unified slots", async () => {
  delete descriptor.conversationView;
  await route()({ id: "map", sessionId: "", locale: "en" });
  expect(uiRequest.mock.calls[0]?.[1]).not.toHaveProperty("projectId");
  await expect(route()({ ...request, toolCallId: "call" })).rejects.toThrow(
    "unified slots",
  );
  expect(uiRequest).toHaveBeenCalledTimes(1);
});
