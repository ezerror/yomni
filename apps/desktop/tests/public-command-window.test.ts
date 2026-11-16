import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { parsePluginManifest, type PluginSource } from "@yomni/plugin-host";
import { BrowserWindow, dialog } from "electron";
import { PluginService } from "../src/main/plugins/plugin-service";

vi.mock("electron", () => ({
  BrowserWindow: {
    getFocusedWindow: vi.fn(() => null),
    getAllWindows: () => [],
  },
  dialog: { showOpenDialog: vi.fn() },
  clipboard: { writeText: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}));

it("keeps the native command's invoking window when its backend opens a directory picker", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-public-command-window-"));
  const command = {
    id: "example.native.pick",
    title: "Choose directory",
    visibility: "public" as const,
    requiredPermissions: ["yomni.fs.read" as const],
    inputSchema: { type: "object", additionalProperties: false },
  };
  const source: PluginSource = {
    manifest: parsePluginManifest({
      id: "example.native",
      name: "Native command fixture",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      permissions: ["yomni.fs.read"],
      declarations: {
        provides: { commands: [command] },
        consumes: {
          commands: [
            {
              id: "yomni.picker.directory",
              reason: "Choose an extension directory from the invoking window",
            },
          ],
        },
      },
    }),
    load: async () => ({
      activate: async (host) => ({
        commands: [
          {
            ...command,
            run: (_input, execution) =>
              host.public!(execution.context).picker.directory({
                title: "Choose extension directory",
              }),
          },
        ],
      }),
    }),
  };
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    [source],
  );
  const window = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    isFocused: () => true,
    webContents: { send: vi.fn() },
  }) as unknown as Electron.BrowserWindow;
  const scope = new AbortController();
  vi.mocked(BrowserWindow.getFocusedWindow).mockClear();
  vi.mocked(dialog.showOpenDialog).mockResolvedValue({
    canceled: false,
    filePaths: ["D:/local-extension"],
  });
  try {
    await service.initialize();
    await service.setEnabled(source.manifest.id, true);
    const native = service.publicSource(
      source.manifest.id,
      { sessionId: "", runId: "", signal: scope.signal },
      { id: "example.native.panel", sessionId: "", locale: "en" },
      window,
      "native:panel",
      [command.id],
    );
    await expect(service.sourceCommand(native, command.id, {})).resolves.toBe(
      "D:/local-extension",
    );
    expect(dialog.showOpenDialog).toHaveBeenCalledExactlyOnceWith(window, {
      title: "Choose extension directory",
      properties: ["openDirectory"],
    });
    expect(BrowserWindow.getFocusedWindow).not.toHaveBeenCalled();

    scope.abort();
    await expect(
      service.sourceCommand(native, command.id, {}),
    ).rejects.toThrow();
    expect(dialog.showOpenDialog).toHaveBeenCalledTimes(1);
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
