import { registerHostCommandStubs } from "./host-command-stubs";
import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
import { UiRegistry } from "../packages/plugin-host/src/ui-registry";
import { ToolRegistry, AgentPluginRuntime } from "@modera/agent-host";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { registerPluginUiIpc } from "../apps/desktop/src/main/ipc/register-plugin-ui-ipc";
import { installRemoteWorkspaceTransport } from "../packages/plugin-sdk/src/workspace-transport";
import { builtPlugin } from "./built-plugin";
import { FileCommandService } from "../apps/desktop/src/main/plugins/files/file-command-service";

it("built file browser passes IPC, service and registry without project probes or read-triggered invalidation", async () => {
  const requests: { operation: string; path: unknown }[] = [];
  const uninstall = installRemoteWorkspaceTransport({
    async file(operation, args) {
      requests.push({ operation, path: args[0] });
      if (operation === "realpath") return args[0];
      if (operation === "readFile") return "";
      if (operation === "readdir")
        return [
          {
            name: "a.txt",
            size: 3,
            isFile: () => true,
            isDirectory: () => false,
            isSymbolicLink: () => false,
          },
        ];
      if (operation === "writeFile") return;
      if (operation === "stat" || operation === "lstat")
        return {
          size: 0,
          mtimeMs: 0,
          mode: 0,
          isFile: () => true,
          isDirectory: () => false,
          isSymbolicLink: () => false,
        };
      throw new Error(`Unexpected remote request ${operation}`);
    },
    spawn() {
      throw new Error("unexpected exec");
    },
    async pty() {
      throw new Error("unexpected PTY");
    },
  });
  const controller = new AbortController();
  const toolRegistry = new ToolRegistry();
  const runtime = new AgentPluginRuntime(
    toolRegistry,
    () => true,
    async () => process.cwd(),
  );
  new FileCommandService("unused-file-grants.json", () => "test").register(
    runtime,
  );
  registerHostCommandStubs(runtime.commands, controller.signal);
  try {
    const { source } = await builtPlugin("file-manager");
    runtime.add(source);
    await runtime.reconcile(new Set([source.manifest.id]));
    const ui = runtime.ui;
    const notify = vi.fn();
    const service = {
      runtime,
      toolRegistry,
      notify,
    };
    const requestUi = registerPluginUiIpc(
      {
        uiList: () => ui.list("p"),
        onUiChanged() {},
        uiRequest: (request: any, context: any) =>
          PluginService.prototype.uiRequest.call(
            service as never,
            request,
            context,
          ),
      } as never,
      {
        get: () => ({ id: "p" }),
        workspacePath: () => "ssh://test/project",
        ensureWorkspace: () => {
          throw new Error(
            "UI must not probe the remote project before every action",
          );
        },
      } as never,
      {
        get: async () => ({
          id: "11111111-1111-4111-8111-111111111111",
          projectId: "p",
          messages: [],
        }),
      } as never,
      {} as never,
      {} as never,
    );
    const request = {
      id: "pal.file-manager.panel",
      sessionId: "11111111-1111-4111-8111-111111111111",
      locale: "en",
    };
    await requestUi(request);
    requests.length = 0;
    const command = (id: string, input: unknown) =>
      PluginService.prototype.uiCommand.call(
        service as never,
        request,
        {
          projectId: "p",
          sessionId: request.sessionId,
          workspacePath: "ssh://test/project",
          runId: "ui",
          signal: controller.signal,
        },
        id,
        input,
      );
    const expanded = await command("pal.file-manager.list", { path: "folder" });
    expect(expanded).toMatchObject({ result: { path: "folder" } });
    // File commands now resolve approved paths at their execution boundary.
    expect(requests.some((item) => item.operation === "realpath")).toBe(true);
    expect(requests.filter((item) => item.operation === "readdir")).toEqual([
      { operation: "readdir", path: "ssh://test/project/folder" },
    ]);
    expect(notify).not.toHaveBeenCalled();
    const nested = await command("pal.file-manager.list", {
      path: "folder/nested",
    });
    expect(nested).toMatchObject({
      result: {
        path: "folder/nested",
        entries: [{ path: "folder/nested/a.txt" }],
      },
    });
    expect(notify).not.toHaveBeenCalled();
    await command("pal.file-manager.list", { path: "" });
    expect(notify).not.toHaveBeenCalled();
    await command("pal.file-manager.create", { path: "new.txt", kind: "file" });
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith({
      owner: "pal.file-manager",
      sessionId: request.sessionId,
    });
  } finally {
    await runtime.close();
    controller.abort();
    uninstall();
  }
});

it("validates readonly action declarations and preserves mutation/unknown invalidations", () => {
  const ui = new UiRegistry(() => true);
  const actions = ["list"];
  const contribution = {
    id: "example.panel",
    slot: "pal.ui.panel" as const,
    actions: ["list", "save"],
    readOnlyActions: actions,
    requiredPermissions: [],
    render: async () => ({ title: "Files", children: [] }),
  };
  ui.register("example", contribution, new AbortController().signal);
  actions.push("save");
  expect(ui.actionChangesState(contribution.id, "list")).toBe(false);
  expect(ui.actionChangesState(contribution.id, "save")).toBe(true);
  expect(ui.actionChangesState("missing", "list")).toBe(true);
  expect(() =>
    new UiRegistry(() => true).register(
      "example",
      { ...contribution, readOnlyActions: ["missing"] },
      new AbortController().signal,
    ),
  ).toThrow("declared actions");
});
