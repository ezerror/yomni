import { it, expect, vi } from "vitest";
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
import { registerPluginUiIpc } from "../apps/desktop/src/main/ipc/register-plugin-ui-ipc";
import type { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import type { ProjectService } from "../apps/desktop/src/main/projects/project-service";
import type { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import type { ApprovalService } from "../apps/desktop/src/main/tools/approval-service";
import type { ToolExecutor } from "../packages/agent-host/src/tool-executor";
import type { ChatMessage, ToolCall, SessionId } from "@modera/contracts";
it("handles streamed/persisting/failed results without trusting renderer data or invoking a success renderer", async () => {
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const call: ToolCall = {
    id: "call",
    name: "web_search",
    input: { query: "actual" },
  };
  let active: ToolCall | undefined;
  let taskWorkspacePath: string | undefined;
  const messages: ChatMessage[] = [];
  const render = vi.fn(async () => ({ title: "success", children: [] }));
  const plugins = {
    uiList: () => [
      { id: "plugin.result", slot: "tool.result", toolNames: ["web_search"] },
    ],
    uiRequest: render,
    onUiChanged: () => {},
  } as unknown as PluginService;
  const request = registerPluginUiIpc(
    plugins,
    {
      get: () => ({ id: "p", path: "D:/fixture" }),
      ensureWorkspace: async () => "D:/fixture",
      workspacePath: () => "D:/fixture",
    } as unknown as ProjectService,
    {
      get: async () => ({ id: sessionId, projectId: "p", messages, ...(taskWorkspacePath ? { scheduledSource: { owner: "plugin", taskId: "task", workbenchId: "plugin.board", projectId: "p", workspace: { kind: "git-worktree", path: taskWorkspacePath } } } : {}) }),
      workspaceSession: async (id: SessionId) => id,
    } as unknown as ConversationService,
    { list: () => [] } as unknown as ApprovalService,
    {
      activeCall: () => active,
      completedCall: () => undefined,
    } as unknown as ToolExecutor,
  );
  const input = {
    id: "plugin.result",
    toolCallId: "call",
    sessionId,
    locale: "en",
    tool: {
      name: "web_search",
      input: { query: "forged" },
      result: '{"results":[]}',
    },
  };
  expect(await request(input)).toMatchObject({
    title: "Waiting for tool result",
    live: true,
    children: [{ type: "progress" }],
  });
  expect(render).not.toHaveBeenCalled();
  await expect(request({ ...input, action: { id: "write" } })).rejects.toThrow(
    "before execution",
  );
  active = call;
  taskWorkspacePath = "D:/task-worktree";
  await request(input);
  expect(render).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tool: { name: "web_search", input: { query: "actual" } },
    }),
    expect.objectContaining({ workspacePath: "D:/task-worktree" }),
  );
  active = undefined;
  expect(await request(input)).toMatchObject({
    title: "Waiting for tool result",
    live: true,
    children: [{ type: "progress" }],
  });
  messages.push({
    id: "assistant",
    role: "assistant",
    content: "",
    toolCalls: [call],
    createdAt: "now",
  });
  await request(input);
  expect(render).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tool: { name: "web_search", input: { query: "actual" } },
    }),
    expect.anything(),
  );
  await expect(request({ ...input, action: { id: "write" } })).rejects.toThrow(
    "before execution",
  );
  messages.push({
    id: "result",
    role: "tool",
    toolCallId: "call",
    content: '{"error":"connect ETIMEDOUT"}',
    createdAt: "now",
  });
  render.mockClear();
  expect(await request(input)).toMatchObject({
    title: "Tool failed",
    children: [{ text: "connect ETIMEDOUT" }],
  });
  expect(render).not.toHaveBeenCalled();
  await expect(request({ ...input, action: { id: "write" } })).rejects.toThrow(
    "after failure",
  );
  active = { ...call, name: "another_tool" };
  await expect(request(input)).rejects.toThrow("does not own");
});
