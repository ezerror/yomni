import type { BrowserWindow, WebContents } from "electron";
import type { AccountSession } from "@modera/contracts";

/** Authentication has its own native frame; workspace geometry is never resized. */
export class AccountWindows {
  private login: BrowserWindow | undefined;
  private started = false;
  private signedIn: boolean;
  private workspaceReady: boolean;
  private pendingRoute: { channel: string; value: unknown } | undefined;

  constructor(
    private readonly options: {
      signedIn: boolean;
      workspaceReady?: boolean;
      workspaces: Set<BrowserWindow>;
      createWorkspace: () => BrowserWindow;
      createLogin: () => BrowserWindow;
    },
  ) {
    this.signedIn = options.signedIn;
    this.workspaceReady = options.workspaceReady ?? true;
  }

  /** Login can work while plugins prepare; workspace waits for its real services. */
  ready(): void {
    this.workspaceReady = true;
    this.show();
  }

  ownsLogin(contents: WebContents): boolean {
    return (
      !!this.login &&
      !this.login.isDestroyed() &&
      this.login.webContents === contents
    );
  }

  notify(session: AccountSession): void {
    if (this.login && !this.login.isDestroyed())
      this.login.webContents.send("user-accounts:changed", session);
    const signedIn = !!session.user;
    if (signedIn === this.signedIn) return;
    this.signedIn = signedIn;
    if (this.started) this.show();
  }

  closeLogin(contents: WebContents): void {
    if (!this.ownsLogin(contents)) throw new Error("登录窗口不可用");
    this.login!.close();
  }

  route(channel: string, value?: unknown): void {
    // Only the latest explicit tray/shortcut destination needs to survive sign-in.
    this.pendingRoute = { channel, value };
    this.show();
  }

  show(): BrowserWindow {
    this.started = true;
    if (!this.signedIn || !this.workspaceReady) {
      for (const workspace of this.options.workspaces) workspace.hide();
      if (!this.login || this.login.isDestroyed()) {
        const login = this.options.createLogin();
        this.login = login;
        login.once("closed", () => {
          if (this.login === login) this.login = undefined;
        });
        login.once("ready-to-show", () => {
          if (
            (!this.signedIn || !this.workspaceReady) &&
            !login.isDestroyed()
          ) {
            login.show();
            login.focus();
          }
        });
      } else if (!this.login.webContents.isLoadingMainFrame()) {
        this.login.show();
        this.login.focus();
      }
      return this.login;
    }

    const existing = [...this.options.workspaces].find(
      (window) => !window.isDestroyed(),
    );
    const workspace = existing ?? this.options.createWorkspace();
    const reveal = () => {
      if (!this.signedIn || workspace.isDestroyed()) return;
      if (workspace.isMinimized()) workspace.restore();
      workspace.show();
      workspace.focus();
      if (this.pendingRoute) {
        workspace.webContents.send(
          this.pendingRoute.channel,
          this.pendingRoute.value,
        );
        this.pendingRoute = undefined;
      }
      // Keep the login sender alive through its final IPC reply.
      const login = this.login;
      login?.hide();
      setImmediate(() => {
        if (this.signedIn && login && !login.isDestroyed()) login.destroy();
      });
    };
    if (existing?.webContents.isLoadingMainFrame())
      workspace.webContents.once("did-finish-load", reveal);
    else if (existing) reveal();
    else workspace.once("ready-to-show", reveal);
    return workspace;
  }
}
