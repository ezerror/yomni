import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ipcMain: Object.assign(new EventEmitter(), {
      handle: (name: string, listener: (...args: any[]) => unknown) =>
        mock.handlers.set(name, listener),
    }),
  };
});
import { ipcMain } from "electron";
import {
  installAccountIpcGuard,
  registerUserAccounts,
} from "../apps/desktop/src/main/users/register-user-accounts";
import { UserAccountService } from "../apps/desktop/src/main/users/user-account-service";

it("gates existing host handlers, rejects plugin account access, and preserves listener removal", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-user-ipc-"));
  try {
    const service = new UserAccountService(join(root, "users.json"));
    await service.initialize();
    installAccountIpcGuard(service);
    const sender = { mainFrame: {} };
    const event = { sender, senderFrame: sender.mainFrame };
    const closeLogin = vi.fn();
    registerUserAccounts(
      service,
      (contents) => contents === (sender as unknown),
      closeLogin,
    );
    mock.handlers.get("user-accounts:close-login")!(event);
    expect(closeLogin).toHaveBeenCalledWith(sender);
    expect(() =>
      mock.handlers.get("user-accounts:close-login")!({
        sender,
        senderFrame: {},
      }),
    ).toThrow("主窗口");
    const protectedHandler = vi.fn(() => "private");
    ipcMain.handle("projects:list", protectedHandler);
    expect(() => mock.handlers.get("projects:list")!(event)).toThrow("登录");
    const setup = {
      username: "owner",
      displayName: "Owner",
      password: "owner-password-123",
    };
    expect(() =>
      mock.handlers.get("user-accounts:setup")!(
        { sender: {}, senderFrame: {} },
        setup,
      ),
    ).toThrow("主窗口");
    expect(() =>
      mock.handlers.get("user-accounts:setup")!(
        { sender, senderFrame: {} },
        setup,
      ),
    ).toThrow("主窗口");
    await mock.handlers.get("user-accounts:setup")!(event, setup);
    expect(await mock.handlers.get("projects:list")!(event)).toBe("private");
    let complete!: (value: string) => void;
    ipcMain.handle(
      "projects:delayed",
      () =>
        new Promise<string>((resolve) => {
          complete = resolve;
        }),
    );
    const pending = mock.handlers.get("projects:delayed")!(event);
    const listener = vi.fn();
    ipcMain.on("desktop-window:command", listener);
    (ipcMain as unknown as EventEmitter).emit(
      "desktop-window:command",
      event,
      "message",
    );
    expect(listener).toHaveBeenCalledTimes(1);
    ipcMain.removeListener("desktop-window:command", listener);
    (ipcMain as unknown as EventEmitter).emit(
      "desktop-window:command",
      event,
      "message",
    );
    expect(listener).toHaveBeenCalledTimes(1);
    ipcMain.on("desktop-window:command", listener);
    await mock.handlers.get("user-accounts:logout")!(event);
    await mock.handlers.get("user-accounts:login")!(
      event,
      setup.username,
      setup.password,
    );
    complete("old-session-data");
    await expect(pending).rejects.toThrow("账户已切换");
    await mock.handlers.get("user-accounts:logout")!(event);
    (ipcMain as unknown as EventEmitter).emit(
      "desktop-window:command",
      event,
      "message",
    );
    expect(listener).toHaveBeenCalledTimes(1);
    expect(() => mock.handlers.get("projects:list")!(event)).toThrow("登录");
    ipcMain.removeListener("desktop-window:command", listener);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
