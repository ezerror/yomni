import { nativeWorkspaceFixture } from "./fixtures/native-workspace";
import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) },
}));
import { ipcMain } from "electron";
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

it("binds native preparation commands to the host frame, project and declared UI", async () => {
  const command = vi.fn(async () => ({ started: true }));
  const render = vi.fn();
  const workspaces = await nativeWorkspaceFixture();
  const { conversation, path } = await workspaces.withWorkspace("p");
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.microphone",
          owner: "example",
          slot: "yomni.conversation.composer",
          audioInput: {
            contributionId: "example.transcribe",
            prepareCommand: "example.prepare",
          },
        },
      ],
      uiCommand: command,
      uiRequest: render,
      onUiChanged() {},
    } as never,
    {} as never,
    undefined,
    undefined,
    workspaces.contexts,
    () => new AbortController().signal,
  );
  const handler = vi
    .mocked(ipcMain.handle)
    .mock.calls.slice()
    .reverse()
    .find(([name]) => name === "yomni.ui.command.execute")![1];
  const sender = { mainFrame: {} };
  const event = { sender, senderFrame: sender.mainFrame } as never;
  const input = {
    request: {
      id: "example.microphone",
      projectId: "p",
      sessionId: conversation.id,
      locale: "en",
    },
    id: "example.prepare",
    input: {},
  };
  expect(await handler(event, input)).toEqual({ started: true });
  expect(command).toHaveBeenCalledWith(
    input.request,
    expect.objectContaining({
      projectId: "p",
      workspacePath: path,
      sessionId: conversation.id,
    }),
    input.id,
    {},
  );
  expect(render).not.toHaveBeenCalled();
  await expect(
    handler({ sender, senderFrame: {} } as never, input),
  ).rejects.toThrow("Host renderer required");
  await expect(
    handler(event, {
      ...input,
      request: { ...input.request, action: { id: "install" } },
    }),
  ).rejects.toThrow();
});

it("admits only a declared preparation command and revokes it with its UI", async () => {
  const execute = vi.fn(async () => ({ started: true }));
  const registry = new UiRegistry(
    () => true,
    execute,
    () => false,
  );
  const declaration = {
    id: "example.microphone",
    slot: "yomni.conversation.composer" as const,
    requiredPermissions: ["yomni.audio.record"],
    audioInput: {
      contributionId: "example.transcribe",
      prepareCommand: "example.prepare",
    },
    commands: ["example.prepare"],
    render: async () => ({ title: "Voice", children: [] }),
  };
  expect(() =>
    registry.register(
      "example",
      { ...declaration, commands: [] },
      new AbortController().signal,
    ),
  ).toThrow("must be declared");
  const dispose = registry.register(
    "example",
    declaration,
    new AbortController().signal,
  );
  const request = {
    id: declaration.id,
    projectId: "p",
    sessionId: "",
    locale: "en",
  };
  const context = {
    projectId: "p",
    sessionId: "",
    runId: "ui",
    signal: new AbortController().signal,
  };
  expect(
    await registry.command(request, context, "example.prepare", {}),
  ).toEqual({ started: true });
  await expect(
    registry.command(request, context, "example.undeclared", {}),
  ).rejects.toThrow("unavailable");
  dispose();
  await expect(
    registry.command(request, context, "example.prepare", {}),
  ).rejects.toThrow("unavailable");
});
