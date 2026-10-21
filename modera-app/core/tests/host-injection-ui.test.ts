import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}));

import { registerPluginUiIpc } from "../apps/desktop/src/main/ipc/register-plugin-ui-ipc";

type Dependencies = Parameters<typeof registerPluginUiIpc>;

function fixture(overrides: Record<string, unknown> = {}) {
  const owner = "modera.wallpaper-engine";
  const uiRequest = vi.fn(async () => ({ title: "Wallpaper", children: [] }));
  const status = {
    granted: true,
    effectiveEnabled: true,
    manifest: {
      id: owner,
      permissions: ["pal.host.inject"],
      hostInjection: { frontend: "assets", script: "host.js" },
    },
    ...overrides,
  };
  const plugins = {
    uiList: () => [
      { id: owner + ".connection", owner, slot: "pal.window.overlay" },
    ],
    list: () => ({ plugins: [status] }),
    uiRequest,
    onUiChanged: vi.fn(),
  } as unknown as Dependencies[0];
  const projects = {
    get: () => ({ id: "project-1" }),
    workspacePath: () => undefined,
  } as unknown as Dependencies[1];
  const request = registerPluginUiIpc(
    plugins,
    projects,
    {} as Dependencies[2],
    {} as Dependencies[3],
    {} as Dependencies[4],
  );
  const input = {
    id: owner + ".connection",
    projectId: "project-1",
    sessionId: "",
    locale: "zh-CN",
  };
  return { request, input, uiRequest };
}

describe("project-scoped privileged host overlay initialization", () => {
  it("initializes a granted host injection before any conversation exists", async () => {
    const { request, input, uiRequest } = fixture();
    await expect(request(input)).resolves.toEqual({
      title: "Wallpaper",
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

  it.each([
    { granted: false },
    { effectiveEnabled: false },
    {
      manifest: {
        id: "modera.wallpaper-engine",
        permissions: ["pal.host.inject"],
      },
    },
    {
      manifest: {
        id: "modera.wallpaper-engine",
        permissions: [],
        hostInjection: { frontend: "assets" },
      },
    },
    {
      manifest: {
        id: "modera.other",
        permissions: ["pal.host.inject"],
        hostInjection: { frontend: "assets" },
      },
    },
  ])("rejects unavailable or unprivileged overlays: %j", async (overrides) => {
    const { request, input, uiRequest } = fixture(overrides);
    await expect(request(input)).rejects.toThrow(
      "Invalid project workbench request",
    );
    expect(uiRequest).not.toHaveBeenCalled();
  });

  it.each([
    { sessionId: "e750d6ba-9488-4133-9b1c-52b5a86e7fb9" },
    { tool: { name: "filesystem_read", input: {} } },
    { toolCallId: "call-1" },
    { approvalId: "e750d6ba-9488-4133-9b1c-52b5a86e7fb9" },
  ])(
    "does not accept conversation or tool authority: %j",
    async (overrides) => {
      const { request, input, uiRequest } = fixture();
      await expect(request({ ...input, ...overrides })).rejects.toThrow(
        "Invalid project workbench request",
      );
      expect(uiRequest).not.toHaveBeenCalled();
    },
  );
});
