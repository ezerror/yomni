import { expect, test, vi } from "vitest";
import type { NotificationService } from "../apps/desktop/src/main/notifications/notification-service";

const fixture = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => any>();
  const contents = { id: 9, mainFrame: {} };
  const window = {
    webContents: contents,
    isDestroyed: () => false,
    isFocused: vi.fn(() => true),
    on: vi.fn(),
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
  const service = {
    subscribe: vi.fn(),
    markConversationRead: vi.fn(async () => {}),
  } as unknown as NotificationService;
  const host = new NotificationHost(service, async () => {});
  host.register();
  fixture.handlers.get("notifications:context")!(
    { sender: fixture.contents, senderFrame: fixture.contents.mainFrame },
    { projectId: "project", sessionId: "session" },
  );
  expect(host.isViewingConversation("project", "session")).toBe(true);
  expect(service.markConversationRead).toHaveBeenCalledWith(
    "project",
    "session",
  );
  expect(host.isViewingConversation("other", "session")).toBe(false);
  expect(host.isViewingConversation("project", "other")).toBe(false);
  fixture.window.isFocused.mockReturnValue(false);
  vi.mocked(service.markConversationRead).mockClear();
  fixture.handlers.get("notifications:context")!(
    { sender: fixture.contents, senderFrame: fixture.contents.mainFrame },
    { projectId: "project", sessionId: "session" },
  );
  expect(service.markConversationRead).not.toHaveBeenCalled();
  expect(host.isViewingConversation("project", "session")).toBe(false);
  fixture.window.isFocused.mockReturnValue(true);
  const focus = fixture.window.on.mock.calls.find(
    (args) => args[0] === "focus",
  )?.[1] as () => void;
  focus();
  expect(service.markConversationRead).toHaveBeenCalledWith(
    "project",
    "session",
  );
  fixture.handlers.get("notifications:context")!(
    { sender: fixture.contents, senderFrame: fixture.contents.mainFrame },
    { projectId: "project" },
  );
  expect(host.isViewingConversation("project", "session")).toBe(false);
});
