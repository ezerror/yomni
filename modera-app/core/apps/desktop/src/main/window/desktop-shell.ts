import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  Tray,
  type MenuItemConstructorOptions,
} from "electron";
import { join } from "node:path";
import type { ConversationSummary } from "@modera/contracts";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { appIcon } from "./app-icon";
import { taskMenuGroups } from "./task-menu";

export class DesktopShell {
  private tray?: Tray;
  private quitting = false;
  private pending = new Set<BrowserWindow>();
  private preference: "ask" | "tray" | "exit" = "ask";
  private timer?: ReturnType<typeof setInterval>;
  private refreshing = false;
  private windows = new Set<BrowserWindow>();
  private updateIcons = () => {
    const icon = appIcon();
    this.tray?.setImage(icon.resize({ width: 32, height: 32 }));
    if (process.platform !== "darwin") {
      for (const window of this.windows) {
        if (!window.isDestroyed()) window.setIcon(icon);
      }
    }
  };
  constructor(
    private readonly options: {
      dataPath: string;
      window: () => BrowserWindow;
      tasks: () => Promise<readonly ConversationSummary[]>;
      route?: (channel: string, value?: unknown) => void;
    },
  ) {}
  async initialize() {
    ipcMain.handle("desktop-shell:close-state", (event) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      return { open: !!window && this.pending.has(window), tray: !!this.tray };
    });
    ipcMain.handle(
      "desktop-shell:close-choice",
      async (event, choice, remember) => {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window || !this.pending.has(window))
          throw new Error("No close request for this window");
        if (
          !["cancel", "tray", "exit"].includes(choice) ||
          typeof remember !== "boolean"
        )
          throw new Error("Invalid close choice");
        if (choice === "tray" && !this.tray)
          throw new Error("System tray unavailable");
        if (choice !== "cancel" && remember) {
          await writeJson(this.path(), { close: choice });
          this.preference = choice;
        }
        this.pending.delete(window);
        if (choice === "tray") window.hide();
        else if (choice === "exit") app.quit();
      },
    );
    const saved = await readJson<{ close?: string }>(this.path(), {});
    if (saved.close === "tray" || saved.close === "exit")
      this.preference = saved.close;
    try {
      this.tray = new Tray(appIcon().resize({ width: 32, height: 32 }));
      this.tray.setToolTip("Modera");
      this.tray.on("double-click", () => this.show());
      this.tray.on("click", () => this.show());
      this.tray.on("right-click", () => {
        void this.refresh().catch(console.warn);
      });
    } catch (error) {
      console.warn("System tray unavailable", error);
    }
    nativeTheme.on("updated", this.updateIcons);
    app.on("before-quit", () => {
      this.quitting = true;
    });
    app.once("will-quit", () => {
      clearInterval(this.timer);
      nativeTheme.off("updated", this.updateIcons);
      this.windows.clear();
      this.tray?.destroy();
    });
    await this.refresh();
    this.timer = setInterval(() => {
      void this.refresh().catch(console.warn);
    }, 5000);
    this.timer.unref();
  }
  private path() {
    return join(this.options.dataPath, "desktop-shell.json");
  }
  attach(window: BrowserWindow) {
    this.windows.add(window);
    window.once("closed", () => this.windows.delete(window));
    if (process.platform !== "darwin") window.setIcon(appIcon());
    window.on("close", (event) => {
      if (this.quitting) return;
      event.preventDefault();
      void this.close(window).catch(console.warn);
    });
  }
  show() {
    const window = this.options.window();
    if (window.isMinimized()) window.restore();
    if (!window.webContents.isLoadingMainFrame()) {
      window.show();
      window.focus();
    }
    return window;
  }
  private send(channel: string, value?: unknown) {
    if (this.options.route) {
      this.options.route(channel, value);
      return;
    }
    const window = this.show();
    const send = () => window.webContents.send(channel, value);
    if (window.webContents.isLoadingMainFrame())
      window.webContents.once("did-finish-load", send);
    else send();
  }
  async command(args: readonly string[]) {
    const id = args.find((arg) => arg.startsWith("--modera-task="))?.slice(14);
    if (id) {
      const task = (await this.options.tasks()).find(
        (item) =>
          item.id === id && !item.deletedAt && !item.archived && !item.hidden,
      );
      if (task) this.open(task);
      else this.show();
    } else if (args.includes("--modera-new-chat"))
      this.send("desktop-shell:new-chat");
    else this.show();
  }
  private open(task: ConversationSummary) {
    this.send("desktop-shell:navigate", {
      projectId: task.projectId,
      target: { type: "conversation", sessionId: task.id },
    });
  }
  private async close(window: BrowserWindow) {
    if (this.pending.has(window)) return;
    let action = this.preference;
    if (action === "tray" && !this.tray) action = "ask";
    if (action === "ask") {
      this.pending.add(window);
      window.once("closed", () => this.pending.delete(window));
      window.webContents.send("desktop-shell:close-request");
      return;
    }
    if (this.quitting || window.isDestroyed()) return;
    if (action === "tray") window.hide();
    else app.quit();
  }
  async refresh() {
    if (this.refreshing || this.quitting) return;
    this.refreshing = true;
    try {
      const groups = taskMenuGroups(await this.options.tasks());
      const entries: MenuItemConstructorOptions[] = [
        { label: "打开 Modera", click: () => this.show() },
        { type: "separator" },
      ];
      for (const group of groups) {
        entries.push({ label: group.label, enabled: false });
        const item = (
          task: ConversationSummary,
        ): MenuItemConstructorOptions => ({
          label: task.title.replaceAll("&", "&&"),
          click: () => this.open(task),
        });
        entries.push(...group.items.slice(0, 3).map(item));
        if (!group.items.length)
          entries.push({ label: "暂无任务", enabled: false });
        if (group.items.length > 3)
          entries.push({
            label: "更多",
            submenu: group.items.slice(3, 30).map(item),
          });
        entries.push({ type: "separator" });
      }
      entries.push(
        { label: "新建会话", click: () => this.send("desktop-shell:new-chat") },
        {
          label: "关闭窗口时…",
          submenu: (["ask", "tray", "exit"] as const)
            .filter((value) => value !== "tray" || this.tray)
            .map((value) => ({
              label: {
                ask: "每次询问",
                tray: "最小化到托盘",
                exit: "退出应用",
              }[value],
              type: "radio" as const,
              checked: this.preference === value,
              click: () => {
                void writeJson(this.path(), { close: value })
                  .then(() => {
                    this.preference = value;
                    return this.refresh();
                  })
                  .catch(console.warn);
              },
            })),
        },
        { type: "separator" },
        { label: "退出", click: () => app.quit() },
      );
      this.tray?.setContextMenu(Menu.buildFromTemplate(entries));
      if (process.platform === "win32" && app.isPackaged) {
        const removed = new Set(
          app.getJumpListSettings().removedItems.map((item) => item.args),
        );
        const task = (item: ConversationSummary) => ({
          type: "task" as const,
          title: item.title.slice(0, 100),
          program: process.execPath,
          args: `--modera-task=${item.id}`,
          iconPath: process.execPath,
          iconIndex: 0,
        });
        app.setJumpList([
          ...groups
            .filter((group) => group.items.length)
            .map((group) => ({
              type: "custom" as const,
              name: group.label,
              items: group.items
                .slice(0, 6)
                .map(task)
                .filter((item) => !removed.has(item.args)),
            }))
            .filter((group) => group.items.length),
          {
            type: "tasks",
            items: [
              {
                type: "task",
                title: "新建会话",
                program: process.execPath,
                args: "--modera-new-chat",
                iconPath: process.execPath,
                iconIndex: 0,
              },
            ],
          },
        ]);
      }
    } finally {
      this.refreshing = false;
    }
  }
}
