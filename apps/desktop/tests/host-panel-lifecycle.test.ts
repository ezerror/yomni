import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) },
}));
import { ipcMain } from "electron";
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";

it("settles late unmount cleanup after close while keeping closed commands and foreign leases rejected", async () => {
  const release = vi.fn();
  registerPluginUiIpc(
    {
      uiList: () => [
        {
          id: "example.panel",
          owner: "example",
          slot: "pal.ui.panel",
          hostRenderer: "fixture",
          sandboxDocuments: true,
        },
      ],
      hostRenderer: async () => "",
      configurationDirectory: async () => undefined,
      uiRequest: async () => ({ title: "Panel", children: [] }),
      onUiChanged() {},
    } as never,
    { get: () => ({ id: "p" }) } as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    { release } as never,
  );
  const handler = (name: string) =>
    vi.mocked(ipcMain.handle).mock.calls.findLast(([id]) => id === name)![1];
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = { sender, senderFrame: sender.mainFrame } as never;
  const call = handler("plugins:host-panel-call");
  for (let index = 0; index < 6; index++) {
    const { token } = await handler("plugins:host-panel-open")(event, {
      id: "example.panel",
      projectId: "p",
      sessionId: "",
      locale: "en",
    });
    await expect(
      call(event, { token, operation: "snapshot" }),
    ).resolves.toMatchObject({ title: "Panel" });
    const foreign = {
      sender: { ...sender, id: 2 },
      senderFrame: sender.mainFrame,
    } as never;
    await expect(
      call(foreign, { token, operation: "document-release", input: "url" }),
    ).rejects.toThrow("Host panel closed");
    await call(event, { token, operation: "close" });
    await expect(
      call(event, {
        token,
        operation: "pal.command.execute",
        input: { id: "pal.host.interaction.list", input: {} },
      }),
    ).resolves.toEqual([]);
    await expect(
      call(event, {
        token,
        operation: "pal.command.execute",
        input: { id: "pal.dialog.confirm", input: {} },
      }),
    ).rejects.toThrow("Host panel closed");
    for (const operation of ["suspend", "document-release", "close"])
      await expect(
        call(event, { token, operation, input: "url" }),
      ).resolves.toBeUndefined();
    for (const operation of ["resume", "snapshot"])
      await expect(call(event, { token, operation })).rejects.toThrow(
        "Host panel closed",
      );
  }
  expect(release).toHaveBeenCalledTimes(6);
});
