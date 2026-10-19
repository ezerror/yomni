import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";

export type PageAnnotationMode = "element" | "region";
export interface PageAnnotationSelection {
  token: string;
  mode: PageAnnotationMode;
  url: string;
  title: string;
  text: string;
  selector?: string;
  bounds: { x: number; y: number; width: number; height: number };
  screenshot: string;
}
interface Entry {
  token: string;
  mode: PageAnnotationMode;
  url: string;
  selecting: boolean;
  selection?: PageAnnotationSelection;
  image?: Buffer;
  assertCurrent(): void;
  changed(): void;
  detach(): void;
}

/** Owns page selection tokens and image bytes inside the trusted host. */
export class PageAnnotations {
  private readonly entries = new Map<WebContents, Entry>();

  start(
    contents: WebContents,
    mode: PageAnnotationMode,
    assertCurrent: () => void,
    onChanged: () => void,
  ): void {
    assertCurrent();
    this.dispose(contents);
    if (contents.isDestroyed()) throw new Error("页面已关闭");
    const entry: Entry = {
      token: randomUUID(),
      mode,
      url: contents.getURL(),
      selecting: true,
      assertCurrent,
      changed: onChanged,
      detach: () => {},
    };
    const receive = (event: Electron.IpcMainEvent, payload: unknown) => {
      if (
        event.sender !== contents ||
        event.senderFrame !== contents.mainFrame ||
        !payload ||
        typeof payload !== "object"
      )
        return;
      const data = payload as Record<string, unknown>;
      if (
        data.token !== entry.token ||
        !entry.selecting ||
        this.entries.get(contents) !== entry
      )
        return;
      try {
        assertCurrent();
      } catch {
        this.cancel(contents);
        return;
      }
      if (contents.isDestroyed() || contents.getURL() !== entry.url) return;
      if (data.cancelled === true) {
        this.cancel(contents);
        return;
      }
      if (data.mode !== mode || !data.bounds || typeof data.bounds !== "object")
        return;
      const box = data.bounds as Record<string, unknown>;
      if (
        ![box.x, box.y, box.width, box.height].every(
          (value) => typeof value === "number" && Number.isFinite(value),
        )
      )
        return;
      const { x, y, width, height } = box as PageAnnotationSelection["bounds"];
      const size = data.viewport as
        { width?: unknown; height?: unknown } | undefined;
      if (
        !size ||
        typeof size.width !== "number" ||
        typeof size.height !== "number" ||
        !Number.isFinite(size.width) ||
        !Number.isFinite(size.height) ||
        size.width < 1 ||
        size.height < 1 ||
        size.width > 32768 ||
        size.height > 32768
      )
        return;
      if (
        x < 0 ||
        y < 0 ||
        width < 2 ||
        height < 2 ||
        x + width > size.width ||
        y + height > size.height ||
        width * height > 40_000_000
      )
        return;
      entry.selecting = false;
      const bounds = {
        x: Math.floor(x),
        y: Math.floor(y),
        width: Math.ceil(width),
        height: Math.ceil(height),
      };
      void contents
        .capturePage(bounds)
        .then((image) => {
          if (
            this.entries.get(contents) !== entry ||
            contents.isDestroyed() ||
            contents.getURL() !== entry.url
          )
            return;
          assertCurrent();
          if (image.isEmpty()) throw new Error("无法截取所选区域");
          const dimensions = image.getSize();
          const scale = Math.min(
            1,
            1920 / Math.max(dimensions.width, dimensions.height),
          );
          const thumbnail =
            scale < 1
              ? image.resize({
                  width: Math.max(1, Math.round(dimensions.width * scale)),
                  height: Math.max(1, Math.round(dimensions.height * scale)),
                })
              : image;
          entry.image = thumbnail.toPNG();
          if (entry.image.length > 25 * 1024 * 1024)
            throw new Error("所选区域图片过大");
          entry.selection = {
            token: entry.token,
            mode,
            url: entry.url,
            title: contents.getTitle(),
            text:
              typeof data.text === "string" ? data.text.slice(0, 12000) : "",
            ...(typeof data.selector === "string"
              ? { selector: data.selector.slice(0, 2000) }
              : {}),
            bounds,
            screenshot: thumbnail.toDataURL(),
          };
          onChanged();
        })
        .catch(() => {
          if (this.entries.get(contents) === entry) this.cancel(contents);
        });
    };
    const navigate = (
      _event: Electron.Event,
      _url: string,
      _inPlace: boolean,
      mainFrame: boolean,
    ) => {
      if (mainFrame) this.cancel(contents);
    };
    const destroyed = () => this.dispose(contents);
    contents.ipc.on("browser:annotation-selection", receive);
    contents.on("did-start-navigation", navigate);
    contents.once("destroyed", destroyed);
    entry.detach = () => {
      contents.ipc.removeListener("browser:annotation-selection", receive);
      contents.removeListener("did-start-navigation", navigate);
      contents.removeListener("destroyed", destroyed);
    };
    this.entries.set(contents, entry);
    contents.send("browser:annotation-mode", { token: entry.token, mode });
    onChanged();
  }

  state(
    contents: WebContents,
  ):
    | { selecting?: PageAnnotationMode; selection?: PageAnnotationSelection }
    | undefined {
    const entry = this.entries.get(contents);
    return entry
      ? {
          ...(entry.selecting ? { selecting: entry.mode } : {}),
          ...(entry.selection ? { selection: entry.selection } : {}),
        }
      : undefined;
  }

  /** Read the captured attachment; callers cancel only after staging succeeds. */
  take(
    contents: WebContents,
    token: string,
  ):
    | { selection: Omit<PageAnnotationSelection, "screenshot">; image: Buffer }
    | undefined {
    const entry = this.entries.get(contents);
    if (
      !entry?.selection ||
      !entry.image ||
      entry.token !== token ||
      contents.isDestroyed() ||
      contents.getURL() !== entry.url
    )
      return;
    entry.assertCurrent();
    const { screenshot: _screenshot, ...selection } = entry.selection;
    const image = entry.image;
    return { selection, image };
  }

  cancel(contents: WebContents): void {
    const entry = this.entries.get(contents);
    this.dispose(contents);
    entry?.changed();
  }

  dispose(contents: WebContents): void {
    const entry = this.entries.get(contents);
    this.entries.delete(contents);
    entry?.detach();
    if (entry && !contents.isDestroyed())
      contents.send("browser:annotation-mode", null);
  }
}
