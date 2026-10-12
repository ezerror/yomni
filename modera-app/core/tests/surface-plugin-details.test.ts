import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../apps/desktop/src/main/plugin-surfaces/surface-service";

it("routes installed plugin details and rejects unknown destinations and unbound callers", () => {
  const service = Object.create(SurfaceService.prototype);
  const sender = {};
  const send = vi.fn();
  service.entries = new Map([
    [
      "settings",
      {
        view: { webContents: sender },
        owner: "modera.prompt-manager",
        projectId: "one",
        slot: "settings",
        request: { id: "modera.prompt-manager", projectId: "one" },
        parent: { webContents: { send } },
      },
    ],
  ]);
  service.plugins = {
    settingsList: () => [{ id: "modera.prompt-manager" }],
    list: () => ({ plugins: [{ manifest: { id: "modera.kanban" } }] }),
  };
  service.openSettings(sender, "plugin-details:modera.kanban");
  expect(send).toHaveBeenCalledWith("surfaces:open-settings", {
    id: "modera.prompt-manager",
    page: "plugin-details:modera.kanban",
  });
  expect(() => service.openSettings(sender, "plugin-details:missing")).toThrow(
    "Plugin unavailable",
  );
  expect(() =>
    service.openSettings({}, "plugin-details:modera.kanban"),
  ).toThrow("Settings unavailable");
  expect(send).toHaveBeenCalledTimes(1);
});
