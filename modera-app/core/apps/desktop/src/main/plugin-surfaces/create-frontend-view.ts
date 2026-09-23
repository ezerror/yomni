import { join } from "node:path";
import { session, WebContentsView } from "electron";
import { assetPath, surfaceCsp } from "./policy";

interface Assets {
  entry: string;
  read(path: string): Promise<{ body: Uint8Array; mime: string }>;
}
export async function createFrontendView(
  id: string,
  assets: Assets,
): Promise<{ view: WebContentsView; url: string }> {
  const origin = `df-plugin-ui://${id}`;
  const url = `${origin}/${assets.entry}`;
  const partition = session.fromPartition(`plugin-ui-${id}`, { cache: false });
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
  let requests = 0,
    bytes = 0,
    pending = 0;
  await partition.protocol.handle("df-plugin-ui", async (request) => {
    if (++requests > 256 || bytes > 32 * 1024 * 1024 || pending >= 4)
      return new Response("Asset budget exceeded", { status: 429 });
    pending++;
    try {
      const asset = await assets.read(assetPath(request.url, origin));
      bytes += asset.body.byteLength;
      if (bytes > 32 * 1024 * 1024) throw new Error("Asset budget exceeded");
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
      pending--;
    }
  });
  try {
    const view = new WebContentsView({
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
    partition.protocol.unhandle("df-plugin-ui");
    throw cause;
  }
}
