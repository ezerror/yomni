import { describe, expect, it, vi } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}));

import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";

type Dependencies = Parameters<typeof registerPluginUiIpc>;

function fixture() {
  const owner = "example.overlay";
  let enabled = true;
  const controller = new AbortController();
  const registry = new UiRegistry(
    (_id, project) => enabled && project === "project-1",
  );
  const dispose = registry.register(
    owner,
    {
      id: owner + ".connection",
      slot: "pal.window.overlay",
      requiredPermissions: [],
      render: async () => ({ title: "Overlay", children: [] }),
    },
    controller.signal,
  );
  const uiRequest = vi.fn(registry.request.bind(registry));
  const plugins = {
    uiList: (project: string) => registry.list(project),
    uiRequest,
    onUiChanged: vi.fn(),
  } as unknown as Dependencies[0];
  const projects = {
    get: () => ({ id: "project-1" }),
    workspacePath: () => undefined,
  } as unknown as Dependencies[1];
  const get = vi.fn(async (_id: string) => null as unknown);
  const request = registerPluginUiIpc(
    plugins,
    projects,
    { get } as unknown as Dependencies[2],
    {} as Dependencies[3],
    {} as Dependencies[4],
  );
  const input = {
    id: owner + ".connection",
    projectId: "project-1",
    sessionId: "",
    locale: "zh-CN",
  };
  return {
    request,
    input,
    uiRequest,
    get,
    disable: () => {
      enabled = false;
    },
    revoke: () => {
      controller.abort();
      dispose();
    },
  };
}

describe("ordinary project overlay contribution", () => {
  it("uses an available public descriptor without host injection metadata or a special plugin identity", async () => {
    const { request, input, uiRequest } = fixture();
    await expect(request(input)).resolves.toEqual({
      title: "Overlay",
      children: [],
    });
    expect(uiRequest).toHaveBeenCalledWith(
      input,
      expect.objectContaining({
        projectId: "project-1",
        sessionId: "",
        runId: "user-interface",
      }),
    );
  });

  it.each(["disabled", "revoked", "unknown"] as const)(
    "rejects a %s contribution through ordinary registry availability",
    async (reason) => {
      const setup = fixture();
      if (reason === "disabled") setup.disable();
      if (reason === "revoked") setup.revoke();
      const input =
        reason === "unknown"
          ? { ...setup.input, id: "example.other.overlay" }
          : setup.input;
      await expect(setup.request(input)).rejects.toThrow(
        "Invalid project workbench request",
      );
      expect(setup.uiRequest).not.toHaveBeenCalled();
    },
  );

  it("binds an existing conversation to the same project before rendering", async () => {
    const { request, input, uiRequest, get } = fixture();
    const sessionId = "e750d6ba-9488-4133-9b1c-52b5a86e7fb9";
    get.mockResolvedValue({ id: sessionId, projectId: "project-1" });
    await expect(request({ ...input, sessionId })).resolves.toEqual({
      title: "Overlay",
      children: [],
    });
    get.mockResolvedValue({ id: sessionId, projectId: "project-2" });
    await expect(request({ ...input, sessionId })).rejects.toThrow(
      "Conversation unavailable in this project",
    );
    expect(uiRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    { tool: { name: "filesystem_read", input: {} } },
    { toolCallId: "call-1" },
    { approvalId: "e750d6ba-9488-4133-9b1c-52b5a86e7fb9" },
  ])("does not accept tool authority: %j", async (overrides) => {
    const { request, input, uiRequest } = fixture();
    await expect(request({ ...input, ...overrides })).rejects.toThrow(
      "Invalid project workbench request",
    );
    expect(uiRequest).not.toHaveBeenCalled();
  });
});
