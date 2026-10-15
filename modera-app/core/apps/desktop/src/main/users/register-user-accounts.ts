import {
  BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { UserAccountService } from "./user-account-service";
import { normalizeAvatarImage } from "./avatar-image";

const publicChannels = new Set([
  "user-accounts:session",
  "user-accounts:setup",
  "user-accounts:login",
  "user-accounts:close-login",
  "app:get-version",
  "app:set-theme",
  "desktop-shell:close-state",
  "desktop-shell:close-choice",
]);

/** Install before registering host handlers so every invoke checks the live session. */
export function installAccountIpcGuard(service: UserAccountService): void {
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) =>
    handle(channel, (event, ...args) => {
      if (!publicChannels.has(channel)) service.requireUser();
      const epoch = service.authenticationEpoch;
      const result = listener(event, ...args);
      if (publicChannels.has(channel) || channel.startsWith("user-accounts:"))
        return result;
      return Promise.resolve(result).then((value) => {
        service.requireUser();
        if (service.authenticationEpoch !== epoch)
          throw new Error("账户已切换，请重新操作");
        return value;
      });
    });
  // Fire-and-forget messages must not bypass the invoke gate while signed out.
  const on = ipcMain.on.bind(ipcMain);
  const removeListener = ipcMain.removeListener.bind(ipcMain);
  type Listener = Parameters<typeof ipcMain.on>[1];
  const wrappers = new Map<string, WeakMap<Listener, Listener>>();
  ipcMain.on = (channel, listener) => {
    let listeners = wrappers.get(channel);
    if (!listeners) {
      listeners = new WeakMap();
      wrappers.set(channel, listeners);
    }
    let guarded = listeners.get(listener);
    if (!guarded) {
      guarded = (event, ...args) => {
        if (!service.session().user) return;
        listener(event, ...args);
      };
      listeners.set(listener, guarded);
    }
    return on(channel, guarded);
  };
  ipcMain.removeListener = (channel, listener) =>
    removeListener(channel, wrappers.get(channel)?.get(listener) ?? listener);
}

export function registerUserAccounts(
  service: UserAccountService,
  isHost: (contents: WebContents) => boolean,
  closeLogin: (contents: WebContents) => void = () => {
    throw new Error("登录窗口不可用");
  },
): void {
  ipcMain.handle("user-accounts:close-login", (event) => {
    if (!isHost(event.sender) || event.senderFrame !== event.sender.mainFrame)
      throw new Error("账户操作必须来自 Modera 主窗口");
    closeLogin(event.sender);
  });
  const register = (
    name: string,
    listener: (...args: unknown[]) => unknown,
  ) => {
    ipcMain.handle(
      `user-accounts:${name}`,
      (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        if (
          !isHost(event.sender) ||
          event.senderFrame !== event.sender.mainFrame
        )
          throw new Error("账户操作必须来自 Modera 主窗口");
        return listener(...args);
      },
    );
  };
  const input = z
    .object({
      username: z.string(),
      displayName: z.string(),
      password: z.string(),
    })
    .strict();
  register("session", () => service.session());
  register("remove-avatar", () => service.setAvatar(null));
  ipcMain.handle("user-accounts:choose-avatar", async (event) => {
    if (!isHost(event.sender) || event.senderFrame !== event.sender.mainFrame)
      throw new Error("账户操作必须来自 Modera 主窗口");
    const actor = service.requireUser();
    const epoch = service.authenticationEpoch;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) throw new Error("主窗口不可用");
    const result = await dialog.showOpenDialog(window, {
      title: "选择头像",
      properties: ["openFile"],
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const file = result.filePaths[0];
    if ((await stat(file)).size > 5 * 1024 * 1024)
      throw new Error("头像图片不能超过 5 MB");
    const avatar = await normalizeAvatarImage(await readFile(file));
    if (
      service.authenticationEpoch !== epoch ||
      service.requireUser().id !== actor.id
    )
      throw new Error("账户已切换，请重新选择头像");
    return service.setAvatar(avatar);
  });
  register("setup", (raw) => service.setup(input.parse(raw)));
  register("login", (name, password) =>
    service.login(z.string().parse(name), z.string().parse(password)),
  );
  register("logout", () => service.logout());
  register("list", () => service.list());
  register("create", (raw) =>
    service.create(
      input.extend({ role: z.enum(["admin", "user"]) }).parse(raw),
    ),
  );
  register("update", (id, patch) =>
    service.update(
      z.string().uuid().parse(id),
      z
        .object({
          displayName: z.string(),
          role: z.enum(["admin", "user"]),
          disabled: z.boolean(),
        })
        .strict()
        .parse(patch),
    ),
  );
  register("reset-password", (id, password) =>
    service.resetPassword(
      z.string().uuid().parse(id),
      z.string().parse(password),
    ),
  );
  register("change-password", (current, next) =>
    service.changePassword(z.string().parse(current), z.string().parse(next)),
  );
}
