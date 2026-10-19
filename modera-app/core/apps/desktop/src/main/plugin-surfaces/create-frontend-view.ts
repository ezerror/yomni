import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { session, WebContentsView, type BrowserWindow } from "electron";
import { guestPageHost } from "../web-preview/guest-page-host";
import { GuestPageView } from "../web-preview/guest-page-view";
import { assetPath, surfaceCsp } from "./policy";

interface Assets {
  entry: string;
  read(path: string): Promise<{ body: Uint8Array; mime: string }>;
}
const bootstraps = new Set<string>();
const assetSessions = new Map<
  string,
  { assets: Assets; requests: number; bytes: number; pending: number }
>();
export async function createFrontendView(
  owner: string,
  projectId: string,
  assets: Assets,
  guest?: { id: string; parent: BrowserWindow; assert(): void },
): Promise<{ view: WebContentsView | GuestPageView; url: string }> {
  const storageId = `p${createHash("sha256")
    .update(JSON.stringify([owner, projectId]))
    .digest("hex")
    .slice(0, 24)}`;
  const origin = `df-plugin-ui://${storageId}`;
  const url = `${origin}/${assets.entry}`;
  const existingState = assetSessions.get(storageId);
  const state = existingState ?? { assets, requests: 0, bytes: 0, pending: 0 };
  state.assets = assets;
  state.requests = 0;
  state.bytes = 0;
  assetSessions.set(storageId, state);
  // ThoughtDAG stores its project index in localStorage and canvases in IndexedDB.
  // Both origin and persistent partition must survive surface remounts and app restarts.
  const partition = session.fromPartition(`persist:plugin-ui-${storageId}`);
  partition.setPermissionRequestHandler((_web, _permission, callback) =>
    callback(false),
  );
  partition.setPermissionCheckHandler(() => false);
  partition.on("will-download", (event) => event.preventDefault());
  // 前端只读自己的静态资源；即便启用了 network.fetch，前端也不能绕过后端权限直接联网。
  partition.webRequest.onBeforeRequest((details, callback) => {
    try {
      assetPath(details.url, origin);
      callback({ cancel: false });
    } catch {
      callback({ cancel: true });
    }
  });
  if (!existingState)
    await partition.protocol.handle("df-plugin-ui", async (request) => {
      if (bootstraps.has(request.url))
        return new Response("<!doctype html><meta charset=utf-8>", {
          headers: {
            "Content-Type": "text/html",
            "Content-Security-Policy": surfaceCsp,
            "Cache-Control": "no-store",
          },
        });
      if (
        ++state.requests > 256 ||
        state.bytes > 32 * 1024 * 1024 ||
        state.pending >= 4
      )
        return new Response("Asset budget exceeded", { status: 429 });
      state.pending++;
      try {
        const asset = await state.assets.read(assetPath(request.url, origin));
        state.bytes += asset.body.byteLength;
        if (state.bytes > 32 * 1024 * 1024)
          throw new Error("Asset budget exceeded");
        return new Response(new Uint8Array(asset.body), {
          headers: {
            "Content-Type": asset.mime,
            "Content-Security-Policy": surfaceCsp,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        });
      } catch {
        return new Response("Frontend asset unavailable", { status: 404 });
      } finally {
        state.pending--;
      }
    });
  try {
    let view: WebContentsView | GuestPageView;
    if (guest) {
      const host = guestPageHost();
      const bootstrap = `${origin}/__modera_guest__/${randomUUID()}`;
      bootstraps.add(bootstrap);
      view = host.create(
        guest.id,
        guest.parent,
        `persist:plugin-ui-${storageId}`,
        guest.assert,
        () => {},
        () => {
          host.remove(guest.id);
          if (
            view instanceof GuestPageView &&
            view.contents &&
            !view.contents.isDestroyed()
          )
            view.contents.close({ waitForBeforeUnload: false });
        },
        bootstrap,
      );
      const closed = () => host.remove(guest.id);
      guest.parent.once("closed", closed);
      try {
        await view.ready();
        guest.assert();
        view.webContents.once("destroyed", closed);
      } catch (error) {
        host.remove(guest.id);
        if (view.contents && !view.contents.isDestroyed())
          view.contents.close();
        throw error;
      } finally {
        bootstraps.delete(bootstrap);
        guest.parent.off("closed", closed);
      }
    } else
      view = new WebContentsView({
        webPreferences: {
          session: partition,
          preload: join(__dirname, "../preload/plugin-frontend.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          spellcheck: false,
          // Heartbeats and terminal output must not pause when another native
          // view covers this surface or the window is temporarily occluded.
          backgroundThrottling: false,
          devTools: false,
          navigateOnDragDrop: false,
        },
      });
    view.setVisible(false);
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event) => event.preventDefault());
    view.webContents.on("will-frame-navigate", (event) => {
      if (event.url !== url) event.preventDefault();
    });
    view.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    return { view, url };
  } catch (cause) {
    throw cause;
  }
}

/** Replace the captured asset reader when a development source changes. */
export function replaceDevelopmentFrontendAssets(
  owner: string,
  projectId: string,
  assets: Assets,
): void {
  const storageId = `p${createHash("sha256")
    .update(JSON.stringify([owner, projectId]))
    .digest("hex")
    .slice(0, 24)}`;
  const state = assetSessions.get(storageId);
  if (state) {
    state.assets = assets;
    state.requests = 0;
    state.bytes = 0;
  }
}
