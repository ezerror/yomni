import { BrowserWindow, ipcMain, protocol } from "electron";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PluginService } from "../plugins/plugin-service";
import { assetPath } from "./policy";
import type { SurfaceService } from "./surface-service";
import { composerWorkbenchBootstrap } from "./composer-workbench-bootstrap";

/** Ephemeral local documents for opaque-origin iframe guests; never workspace paths. */
export function registerDocumentProtocol(
  plugins: PluginService,
  surfaces?: SurfaceService,
) {
  const documents = new Map<
    string,
    {
      owner: number;
      html: string;
      requests: number;
      bytes: number;
      pending: number;
      assets?: ReturnType<PluginService["frontend"]>;
      composer?: { validate: () => void };
    }
  >();
  const owners = new Set<number>();
  const parent = (event: Electron.IpcMainInvokeEvent) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    return event.sender;
  };
  const create = (
    sender: Electron.WebContents,
    html: string,
    assets?: ReturnType<PluginService["frontend"]>,
    composer?: { validate: () => void },
  ) => {
    if (
      [...documents.values()].filter((item) => item.owner === sender.id)
        .length >= 16
    )
      throw new Error("Document limit reached");
    if (!owners.has(sender.id)) {
      owners.add(sender.id);
      const owner = sender.id;
      const clear = () => {
        for (const [id, doc] of documents)
          if (doc.owner === owner) documents.delete(id);
      };
      sender.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) clear();
      });
      sender.on("will-frame-navigate", (event) => {
        if (
          event.initiator?.url.startsWith("pal-plugin-document:") &&
          event.url !== event.frame?.url
        )
          event.preventDefault();
      });
      sender.once("destroyed", () => {
        clear();
        owners.delete(owner);
      });
    }
    const origin = `pal-plugin-document://${randomUUID()}`;
    const url = `${origin}/${assets?.entry ?? "index.html"}`;
    documents.set(origin, {
      owner: sender.id,
      html,
      requests: 0,
      bytes: 0,
      pending: 0,
      ...(assets ? { assets } : {}),
      ...(composer ? { composer } : {}),
    });
    return url;
  };
  ipcMain.handle("surfaces:document", (event, value: unknown) => {
    return create(parent(event), z.string().max(262144).parse(value));
  });
  ipcMain.handle(
    "surfaces:composer-workbench-document",
    (event, value: unknown) => {
      const sender = parent(event),
        window = BrowserWindow.fromWebContents(sender)!;
      const id = z.string().uuid().parse(value);
      if (!surfaces) throw new Error("Native composer frame unavailable");
      const assets = surfaces.composerWorkbenchAssets(window, id);
      return create(sender, "", assets, {
        validate: () => {
          surfaces.composerWorkbenchAssets(window, id);
        },
      });
    },
  );
  ipcMain.handle("surfaces:stage-document", (event, value: unknown) => {
    const sender = parent(event);
    const request = z
      .object({
        id: z.string().min(1).max(200),
        projectId: z.string().max(200),
      })
      .strict()
      .parse(value);
    const descriptor = plugins
      .uiList(request.projectId)
      .find(
        (item) =>
          item.id === request.id &&
          item.slot === "pal.conversation.stage" &&
          item.stage?.embedded,
      );
    if (!descriptor?.frontend) throw new Error("Embedded stage unavailable");
    return create(
      sender,
      "",
      plugins.frontend(
        descriptor.owner,
        request.projectId,
        descriptor.frontend,
      ),
    );
  });
  ipcMain.handle("surfaces:release-document", (event, value: unknown) => {
    const sender = parent(event);
    const url = z.string().max(200).parse(value);
    const origin = `pal-plugin-document://${new URL(url).host}`;
    if (documents.get(origin)?.owner === sender.id) documents.delete(origin);
  });
  protocol.handle("pal-plugin-document", async (request) => {
    const address = new URL(request.url);
    const origin = `pal-plugin-document://${address.host}`;
    const document = documents.get(origin);
    if (!document) return new Response("Document unavailable", { status: 404 });
    if (
      ++document.requests > 256 ||
      document.bytes > 32 * 1024 * 1024 ||
      document.pending >= 4
    )
      return new Response("Asset budget exceeded", { status: 429 });
    document.pending++;
    let body: string | Uint8Array = document.html,
      mime = "text/html; charset=utf-8";
    try {
      document.composer?.validate();
      if (document.assets) {
        const path = assetPath(request.url, origin);
        const asset =
          document.composer && path === "__pal_composer_bridge.js"
            ? {
                body: new TextEncoder().encode(composerWorkbenchBootstrap),
                mime: "text/javascript; charset=utf-8",
              }
            : await document.assets.read(path);
        document.bytes += asset.body.byteLength;
        if (asset.body.byteLength > 8 * 1024 * 1024)
          throw new Error("Asset budget exceeded");
        body = new Uint8Array(asset.body);
        mime = asset.mime;
        if (document.composer && path === document.assets.entry)
          body = `<!doctype html><script src="/__pal_composer_bridge.js"></script>${new TextDecoder().decode(body)}`;
      } else if (address.pathname !== "/index.html")
        return new Response("Not found", { status: 404 });
    } catch {
      return new Response("Stage unavailable", { status: 404 });
    } finally {
      document.pending--;
    }
    return new Response(
      typeof body === "string" ? body : new Uint8Array(body),
      {
        headers: {
          "Content-Type": mime,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": `default-src 'none'; script-src 'unsafe-inline' ${origin}; style-src 'unsafe-inline' ${origin}; img-src data:; media-src http://127.0.0.1:*; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts`,
        },
      },
    );
  });
}
