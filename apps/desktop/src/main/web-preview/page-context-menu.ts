import { randomUUID } from "node:crypto";
import { shell, type ContextMenuParams, type WebContents } from "electron";
import type {
  WebPreviewContextAction,
  WebPreviewContextMenu,
} from "@anypal/contracts";
import { webUrl } from "./policy";
import { writeClipboardText } from "../platform/clipboard";
interface BoundMenu {
  view: WebPreviewContextMenu;
  params: ContextMenuParams;
  contents: WebContents;
  expiresAt: number;
  frameProcessId?: number;
  frameRoutingId?: number;
}
function isWebUrl(value: string): boolean {
  try {
    webUrl(value);
    return true;
  } catch {
    return false;
  }
}
/** Keeps native targets in the host. The plugin receives action availability, never clipboard or selected text. */
export class PageContextMenus {
  private readonly entries = new Map<string, BoundMenu>();
  invalidate(page: string): void {
    this.entries.delete(page);
  }
  navigating(
    page: string,
    mainFrame: boolean,
    processId: number,
    routingId: number,
  ): void {
    const menu = this.entries.get(page);
    if (
      mainFrame ||
      (menu?.frameProcessId === processId && menu?.frameRoutingId === routingId)
    )
      this.invalidate(page);
  }
  view(page: string): WebPreviewContextMenu | undefined {
    const menu = this.entries.get(page);
    if (!menu || menu.expiresAt < Date.now()) {
      this.invalidate(page);
      return undefined;
    }
    return menu.view;
  }
  capture(
    page: string,
    contents: WebContents,
    params: ContextMenuParams,
    origin: { x: number; y: number },
    multiple: boolean,
    presentationScale = 1,
  ): void {
    const actions: WebPreviewContextMenu["actions"] = [];
    const add = (id: WebPreviewContextAction, enabled = true) =>
      actions.push({ id, enabled });
    if (params.linkURL) {
      if (isWebUrl(params.linkURL)) {
        add("open-link");
        if (multiple) add("open-link-background");
        add("external-link");
      }
      if (params.linkURL.length <= 4000) add("copy-link");
    }
    if (params.mediaType === "image" && params.hasImageContents) {
      if (isWebUrl(params.srcURL)) add("open-image");
      add("copy-image");
      if (params.srcURL.length <= 4000) add("copy-image-address");
    }
    if (params.isEditable) {
      add("cut", params.editFlags.canCut);
      add("copy", params.editFlags.canCopy);
      add("paste", params.editFlags.canPaste);
      add("select-all", params.editFlags.canSelectAll);
    } else if (
      params.selectionText &&
      !params.formControlType.endsWith("password")
    ) {
      add("copy", params.editFlags.canCopy);
    }
    if (
      !params.isEditable &&
      !params.selectionText &&
      !params.linkURL &&
      params.mediaType === "none"
    ) {
      add("back", contents.navigationHistory.canGoBack());
      add("forward", contents.navigationHistory.canGoForward());
      add("reload", !!contents.getURL());
    }
    add("inspect");
    this.entries.set(page, {
      contents,
      params,
      expiresAt: Date.now() + 60000,
      ...(params.frame
        ? {
            frameProcessId: params.frame.processId,
            frameRoutingId: params.frame.routingId,
          }
        : {}),
      view: {
        token: randomUUID(),
        x: origin.x + params.x / presentationScale,
        y: origin.y + params.y / presentationScale,
        actions,
      },
    });
  }
  dismiss(page: string, token: string): void {
    if (this.entries.get(page)?.view.token === token) this.invalidate(page);
  }
  async execute(
    page: string,
    contents: WebContents,
    token: string,
    action: WebPreviewContextAction,
    open: (url: string, background: boolean) => void,
  ): Promise<void> {
    const menu = this.entries.get(page);
    if (
      !menu ||
      menu.contents !== contents ||
      contents.isDestroyed() ||
      menu.expiresAt < Date.now() ||
      menu.view.token !== token ||
      !menu.view.actions.some((item) => item.id === action && item.enabled)
    )
      throw new Error("Page menu expired");
    this.invalidate(page);
    const p = menu.params;
    switch (action) {
      case "back":
        if (contents.navigationHistory.canGoBack())
          contents.navigationHistory.goBack();
        break;
      case "forward":
        if (contents.navigationHistory.canGoForward())
          contents.navigationHistory.goForward();
        break;
      case "reload":
        contents.reload();
        break;
      case "cut":
        contents.cut();
        break;
      case "copy":
        contents.copy();
        break;
      case "paste":
        contents.paste();
        break;
      case "select-all":
        contents.selectAll();
        break;
      case "copy-link":
        await writeClipboardText(p.linkURL);
        break;
      case "copy-image-address":
        await writeClipboardText(p.srcURL);
        break;
      case "copy-image":
        contents.copyImageAt(p.x, p.y);
        break;
      case "open-link":
        open(webUrl(p.linkURL), false);
        break;
      case "open-link-background":
        open(webUrl(p.linkURL), true);
        break;
      case "open-image":
        open(webUrl(p.srcURL), false);
        break;
      case "external-link":
        await shell.openExternal(webUrl(p.linkURL));
        break;
      case "inspect":
        contents.openDevTools({ mode: "detach" });
        contents.inspectElement(p.x, p.y);
        break;
    }
  }
}
