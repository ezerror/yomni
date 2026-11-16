import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";

it("routes installed plugin details and rejects unknown destinations and unbound callers", () => {
  const service = Object.create(SurfaceService.prototype);
  const sender = {};
  const send = vi.fn();
  service.entries = new Map([
    [
      "settings",
      {
        view: { webContents: sender },
        owner: "yomni.prompt-manager",
        projectId: "one",
        slot: "yomni.ui.settings",
        request: { id: "yomni.prompt-manager", projectId: "one" },
        parent: { webContents: { send } },
      },
    ],
  ]);
  service.plugins = {
    settingsList: () => [{ id: "yomni.prompt-manager" }],
    list: () => ({ plugins: [{ manifest: { id: "example.details" } }] }),
  };
  service.openSettings(sender, "plugin-details:example.details");
  expect(send).toHaveBeenCalledWith("surfaces:open-settings", {
    id: "yomni.prompt-manager",
    page: "plugin-details:example.details",
  });
  expect(() => service.openSettings(sender, "plugin-details:missing")).toThrow(
    "Plugin unavailable",
  );
  expect(() =>
    service.openSettings({}, "plugin-details:example.details"),
  ).toThrow("Settings unavailable");
  expect(send).toHaveBeenCalledTimes(1);
});
