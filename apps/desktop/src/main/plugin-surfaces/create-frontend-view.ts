import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { session, WebContentsView, type BrowserWindow } from "electron";
import { guestPageHost } from "../web-preview/guest-page-host";
import { GuestPageView } from "../web-preview/guest-page-view";
import { assetPath, surfaceCsp } from "./policy";

interface Assets {
  entry: string;
  scopeKey?: string;
  read(path: string): Promise<{ body: Uint8Array; mime: string }>;
  route?(
    path: string,
    method: "GET" | "POST",
    input: unknown,
    signal: AbortSignal,
  ): Promise<unknown>;
}
const bootstraps = new Set<string>();
const assetSessions = new Map<
  string,
  {
    assets: Assets;
    requests: number;
    bytes: number;
    pending: number;
    routePending: number;
  }
>();
const frontendStorageId = (owner: string, projectId: string, assets: Assets) =>
  `p${createHash("sha256")
    .update(
      JSON.stringify(
        assets.scopeKey
          ? [owner, projectId, assets.scopeKey]
          : [owner, projectId],
      ),
    )
    .digest("hex")
    .slice(0, 24)}`;
export async function createFrontendView(
  owner: string,
  projectId: string,
  assets: Assets,
  guest?: { id: string; parent: BrowserWindow; assert(): void },
): Promise<{ view: WebContentsView | GuestPageView; url: string }> {
  const storageId = frontendStorageId(owner, projectId, assets);
  const origin = `pal-plugin-ui://${storageId}`;
  const url = `${origin}/${assets.entry}`;
  const existingState = assetSessions.get(storageId);
  const state = existingState ?? {
    assets,
    requests: 0,
    bytes: 0,
    pending: 0,
    routePending: 0,
  };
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
  if (!existingState)
    partition.on("will-download", (event, item, contents) => {
      // Plugin-generated blobs can be saved through Electron's normal save dialog.
      // Remote or other-origin downloads remain outside the frontend contract.
      if (
        !item.getURL().startsWith(`blob:${origin}/`) ||
        !contents.getURL().startsWith(`${origin}/`)
      )
        event.preventDefault();
    });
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
    await partition.protocol.handle("pal-plugin-ui", async (request) => {
      if (bootstraps.has(request.url))
        return new Response("<!doctype html><meta charset=utf-8>", {
          headers: {
            "Content-Type": "text/html",
            "Content-Security-Policy": surfaceCsp,
            "Cache-Control": "no-store",
          },
        });
      let path: string;
      try {
        path = assetPath(request.url, origin);
      } catch {
        return new Response("Frontend path unavailable", { status: 404 });
      }
      if (path.startsWith("__pal_api__/")) {
        if (!state.assets.route || state.routePending >= 4)
          return new Response("Route unavailable", { status: 404 });
        if (request.method !== "GET" && request.method !== "POST")
          return new Response("Method unavailable", { status: 405 });
        state.routePending++;
        try {
          let input: unknown = {};
          if (request.method === "POST") {
            if (
              !request.headers
                .get("content-type")
                ?.startsWith("application/json")
            )
              return new Response("JSON required", { status: 415 });
            const reader = request.body?.getReader();
            const chunks: Uint8Array[] = [];
            let size = 0;
            if (reader)
              while (true) {
                const next = await reader.read();
                if (next.done) break;
                size += next.value.byteLength;
                if (size > 4096) {
                  await reader.cancel();
                  return new Response("Request too large", { status: 413 });
                }
                chunks.push(next.value);
              }
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, offset);
              offset += chunk.byteLength;
            }
            input = JSON.parse(new TextDecoder().decode(bytes));
          }
          const result = await state.assets.route(
            path.slice("__pal_api__/".length),
            request.method,
            input,
            request.signal,
          );
          const body = JSON.stringify(result ?? null);
          if (body.length > 100000)
            return new Response("Response too large", { status: 413 });
          return new Response(body, {
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        } catch {
          return new Response(JSON.stringify({ error: "Route failed" }), {
            status: 400,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        } finally {
          state.routePending--;
        }
      }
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
      const bootstrap = `${origin}/__pal_guest__/${randomUUID()}`;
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
  const storageId = frontendStorageId(owner, projectId, assets);
  const state = assetSessions.get(storageId);
  if (state) {
    state.assets = assets;
    state.requests = 0;
    state.bytes = 0;
  }
}
