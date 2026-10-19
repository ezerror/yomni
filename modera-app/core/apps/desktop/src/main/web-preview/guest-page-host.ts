import {
  app,
  BrowserWindow,
  ipcMain,
  session,
  type WebContents,
} from "electron";
import { z } from "zod";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { BrowserGuestSnapshot } from "@modera/contracts";
import { GuestPageView } from "./guest-page-view";

interface Entry {
  id: string;
  parent: BrowserWindow;
  view: GuestPageView;
  admitted: boolean;
  frontend: boolean;
  timeout: ReturnType<typeof setTimeout>;
  assert(): void;
  attach(contents: WebContents): void;
  close(): void;
}

/** Only the authenticated host document may mount a host-issued, single-use guest. */
export class GuestPageHost {
  private entries = new Map<string, Entry>();
  private parents = new WeakSet<BrowserWindow>();
  private revisions = new WeakMap<BrowserWindow, number>();
  private pending = new WeakSet<BrowserWindow>();
  private attached = new Map<
    number,
    { parent: BrowserWindow; contents: WebContents }
  >();
  constructor() {
    // Admission is installed before any guest request, not only after the first panel opens.
    for (const parent of BrowserWindow.getAllWindows()) this.bind(parent);
    app.on("browser-window-created", (_event, parent) => this.bind(parent));
    ipcMain.handle("browser:guest-attach", (event, input: unknown) => {
      const value = z
        .object({
          id: z.string().uuid(),
          contents: z.number().int().positive(),
        })
        .strict()
        .parse(input);
      const entry = this.entries.get(value.id);
      const pending = this.attached.get(value.contents);
      if (
        event.senderFrame !== event.sender.mainFrame ||
        !entry ||
        !pending ||
        pending.parent !== entry.parent ||
        entry.parent.webContents !== event.sender ||
        entry.view.contents ||
        !entry.admitted ||
        pending.contents.hostWebContents !== event.sender ||
        pending.contents.getURL() !== entry.view.bootstrap ||
        pending.contents.session !== session.fromPartition(entry.view.partition)
      )
        throw new Error("Browser guest admission expired");
      entry.assert();
      this.attached.delete(value.contents);
      clearTimeout(entry.timeout);
      entry.view.bind(pending.contents);
      pending.contents.once("destroyed", () => entry.close());
      try {
        entry.attach(pending.contents);
      } catch (error) {
        entry.close();
        throw error;
      }
    });
    ipcMain.handle("browser:guests", (event) => {
      const parent = [...this.entries.values()].find(
        (entry) => entry.parent.webContents === event.sender,
      )?.parent;
      if (event.senderFrame !== event.sender.mainFrame)
        throw new Error("Host document required");
      return parent ? this.snapshot(parent) : { revision: 0, pages: [] };
    });
  }
  create(
    id: string,
    parent: BrowserWindow,
    partition: string,
    assert: () => void,
    attach: (contents: WebContents) => void,
    close: () => void,
    frontendBootstrap?: string,
  ) {
    const lease = randomUUID();
    const bootstrap =
      frontendBootstrap ??
      `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta name="modera-page" content="${lease}">`)}`;
    const view = new GuestPageView(partition, bootstrap, () =>
      this.changed(parent),
    );
    const timeout = setTimeout(() => {
      if (!view.contents) close();
    }, 10000);
    this.entries.set(id, {
      id,
      parent,
      view,
      assert,
      attach,
      close,
      timeout,
      admitted: false,
      frontend: !!frontendBootstrap,
    });
    this.bind(parent);
    this.changed(parent);
    return view;
  }
  private bind(parent: BrowserWindow) {
    if (this.parents.has(parent)) return;
    this.parents.add(parent);
    parent.webContents.on(
      "will-attach-webview",
      (event, preferences, params) => {
        const entry = [...this.entries.values()].find(
          (item) =>
            item.parent === parent && item.view.bootstrap === params.src,
        );
        try {
          if (
            !entry ||
            entry.admitted ||
            entry.view.partition !== params.partition
          )
            throw new Error("Unregistered browser guest");
          entry.assert();
          entry.admitted = true;
          // Ignore guest-supplied preferences, preload and privileges.
          delete preferences.preload;
          delete (preferences as Record<string, unknown>).preloadURL;
          Object.assign(preferences, {
            session: session.fromPartition(entry.view.partition, {
              cache: false,
            }),
            partition: entry.view.partition,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            nodeIntegrationInWorker: false,
            webSecurity: true,
            webviewTag: false,
            devTools: !entry.frontend,
            backgroundThrottling: !entry.frontend,
            allowRunningInsecureContent: false,
            experimentalFeatures: false,
            disableDialogs: true,
            disableHtmlFullscreenWindowResize: true,
            navigateOnDragDrop: false,
            spellcheck: false,
            plugins: false,
            // Only registered local frontends receive the restricted plugin bridge.
            preload: join(
              __dirname,
              entry.frontend
                ? "../preload/plugin-frontend.cjs"
                : "../preload/browser-page.cjs",
            ),
          });
        } catch {
          event.preventDefault();
        }
      },
    );
    parent.webContents.on("did-attach-webview", (_event, contents) => {
      this.attached.set(contents.id, { parent, contents });
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      const timeout = setTimeout(() => {
        if (this.attached.delete(contents.id) && !contents.isDestroyed())
          contents.close({ waitForBeforeUnload: false });
      }, 10000);
      contents.once("destroyed", () => clearTimeout(timeout));
      contents.once("destroyed", () => this.attached.delete(contents.id));
    });
    parent.webContents.once("render-process-gone", () => {
      for (const entry of [...this.entries.values()])
        if (entry.parent === parent) entry.close();
    });
  }
  private snapshot(parent: BrowserWindow): BrowserGuestSnapshot {
    const zoom = parent.webContents.getZoomFactor();
    const pages = [...this.entries.values()]
      .filter((entry) => entry.parent === parent)
      .map((entry) => {
        const rect = entry.view.getBounds();
        let authorized = true;
        try {
          entry.assert();
        } catch {
          authorized = false;
        }
        return {
          id: entry.id,
          src: entry.view.bootstrap,
          partition: entry.view.partition,
          visible: authorized && entry.view.getVisible(),
          fullscreen: entry.view.fullscreen,
          backgroundColor: entry.view.backgroundColor,
          bounds: {
            x: rect.x / zoom,
            y: rect.y / zoom,
            width: rect.width / zoom,
            height: rect.height / zoom,
          },
        };
      });
    return { revision: this.revisions.get(parent) ?? 0, pages };
  }
  changed(parent: BrowserWindow) {
    this.revisions.set(parent, (this.revisions.get(parent) ?? 0) + 1);
    if (this.pending.has(parent)) return;
    this.pending.add(parent);
    queueMicrotask(() => {
      this.pending.delete(parent);
      if (!parent.isDestroyed() && !parent.webContents.isDestroyed())
        parent.webContents.send(
          "browser:guests-changed",
          this.snapshot(parent),
        );
    });
  }
  remove(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    clearTimeout(entry.timeout);
    entry.view.dispose();
    this.changed(entry.parent);
  }
}

let sharedHost: GuestPageHost | undefined;
export function guestPageHost(): GuestPageHost {
  return (sharedHost ??= new GuestPageHost());
}
