import { expect, test, vi } from "vitest";
import type { NotificationService } from "../apps/desktop/src/main/notifications/notification-service";

const fixture = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => any>();
  const contents = { id: 9, mainFrame: {} };
  const window = {
    webContents: contents,
    isDestroyed: () => false,
    isFocused: vi.fn(() => true),
  };
  return { handlers, contents, window };
});
vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [fixture.window],
    fromWebContents: () => fixture.window,
  },
  ipcMain: {
    handle: (id: string, callback: (...args: any[]) => any) =>
      fixture.handlers.set(id, callback),
    on: vi.fn(),
  },
  Notification: {},
  WebContentsView: class {},
}));
import { NotificationHost } from "../apps/desktop/src/main/notifications/notification-host";

test("completion suppression requires a focused window showing the exact project and conversation", () => {
  const service = { subscribe: vi.fn() } as unknown as NotificationService;
  const host = new NotificationHost(service, async () => {});
  host.register();
  fixture.handlers.get("notifications:context")!(
    { sender: fixture.contents, senderFrame: fixture.contents.mainFrame },
    { projectId: "project", sessionId: "session" },
  );
  expect(host.isViewingConversation("project", "session")).toBe(true);
  expect(host.isViewingConversation("other", "session")).toBe(false);
  expect(host.isViewingConversation("project", "other")).toBe(false);
  fixture.window.isFocused.mockReturnValue(false);
  expect(host.isViewingConversation("project", "session")).toBe(false);
  fixture.window.isFocused.mockReturnValue(true);
  fixture.handlers.get("notifications:context")!(
    { sender: fixture.contents, senderFrame: fixture.contents.mainFrame },
    { projectId: "project" },
  );
  expect(host.isViewingConversation("project", "session")).toBe(false);
});
