import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";

export type PageAnnotationMode = "element" | "region";
type Bounds = { x: number; y: number; width: number; height: number };
export interface PageAnnotationSelection {
  token: string;
  mode: PageAnnotationMode;
  url: string;
  title: string;
  text: string;
  selector?: string;
  bounds: Bounds;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
  screenshot: string;
  commentId?: string;
  comment?: string;
  styles?: Record<string, string>;
  styleChanges?: import("@anypal/contracts").AnnotationStyleChange[];
}
export interface PageAnnotationComment extends PageAnnotationSelection {
  id: string;
  number: number;
  comment: string;
}
interface SavedComment {
  value: PageAnnotationComment;
  image: Buffer;
}
interface Entry {
  token: string;
  mode: PageAnnotationMode;
  url: string;
  selecting: boolean;
  markersVisible: boolean;
  previewOriginal: boolean;
  selection?: PageAnnotationSelection;
  image?: Buffer;
  comments: SavedComment[];
  assertCurrent(): void;
  changed(): void;
  detach(): void;
}

/** Keeps screenshots and annotation ownership inside the trusted host. */
export class PageAnnotations {
  private readonly entries = new Map<WebContents, Entry>();

  start(
    contents: WebContents,
    mode: PageAnnotationMode,
    assertCurrent: () => void,
    onChanged: () => void,
  ): void {
    assertCurrent();
    if (contents.isDestroyed()) throw new Error("页面已关闭");
    const previous = this.entries.get(contents);
    const comments =
      previous?.url === contents.getURL() ? previous.comments : [];
    previous?.detach();
    const entry: Entry = {
      token: randomUUID(),
      mode,
      url: contents.getURL(),
      selecting: true,
      markersVisible: previous?.markersVisible ?? true,
      previewOriginal: false,
      comments,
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
      if (data.token !== entry.token || this.entries.get(contents) !== entry)
        return;
      try {
        entry.assertCurrent();
      } catch {
        this.cancel(contents);
        return;
      }
      if (contents.isDestroyed() || contents.getURL() !== entry.url) return;
      if (typeof data.commentId === "string") {
        this.edit(contents, data.commentId);
        return;
      }
      if (data.cancelled === true) {
        this.cancel(contents);
        return;
      }
      const bounds = this.readBounds(data.bounds);
      const viewport = data.viewport as
        | { width?: unknown; height?: unknown }
        | undefined;
      if (
        !bounds ||
        !viewport ||
        typeof viewport.width !== "number" ||
        typeof viewport.height !== "number" ||
        !Number.isFinite(viewport.width) ||
        !Number.isFinite(viewport.height) ||
        viewport.width < 1 ||
        viewport.height < 1 ||
        viewport.width > 32768 ||
        viewport.height > 32768
      )
        return;
      if (data.positionOnly === true) {
        if (entry.selection) {
          entry.selection = {
            ...entry.selection,
            bounds,
            viewport: { width: viewport.width, height: viewport.height },
          };
          entry.changed();
        }
        return;
      }
      if (
        !entry.selecting ||
        (data.mode !== "element" && data.mode !== "region")
      )
        return;
      if (
        bounds.x < 0 ||
        bounds.y < 0 ||
        bounds.width < 2 ||
        bounds.height < 2 ||
        bounds.x + bounds.width > viewport.width + 1 ||
        bounds.y + bounds.height > viewport.height + 1 ||
        bounds.width * bounds.height > 40_000_000
      )
        return;
      entry.selecting = false;
      const token = entry.token;
      const scroll = data.scroll as { x?: unknown; y?: unknown } | undefined;
      void contents
        .capturePage(bounds)
        .then((image) => {
          if (
            this.entries.get(contents) !== entry ||
            entry.token !== token ||
            contents.isDestroyed() ||
            contents.getURL() !== entry.url
          )
            return;
          entry.assertCurrent();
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
            token,
            mode: data.mode as PageAnnotationMode,
            url: entry.url,
            title: contents.getTitle(),
            text:
              typeof data.text === "string" ? data.text.slice(0, 12000) : "",
            ...(typeof data.selector === "string"
              ? { selector: data.selector.slice(0, 2000) }
              : {}),
            bounds,
            viewport: {
              width: viewport.width as number,
              height: viewport.height as number,
            },
            scroll: {
              x:
                typeof scroll?.x === "number" && Number.isFinite(scroll.x)
                  ? scroll.x
                  : 0,
              y:
                typeof scroll?.y === "number" && Number.isFinite(scroll.y)
                  ? scroll.y
                  : 0,
            },
            screenshot: thumbnail.toDataURL(),
            ...(data.styles && typeof data.styles === "object"
              ? { styles: data.styles as Record<string, string> }
              : {}),
          };
          contents.send("browser:annotation-captured", { token });
          entry.changed();
        })
        .catch(() => {
          if (this.entries.get(contents) === entry && entry.token === token)
            this.cancel(contents);
        });
    };
    const navigate = (
      _event: Electron.Event,
      _url: string,
      _inPlace: boolean,
      mainFrame: boolean,
    ) => {
      if (mainFrame) {
        this.dispose(contents);
        onChanged();
      }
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
    this.sync(contents, entry);
    onChanged();
  }

  state(contents: WebContents) {
    const entry = this.entries.get(contents);
    return entry
      ? {
          ...(entry.selecting ? { selecting: entry.mode } : {}),
          ...(entry.selection ? { selection: entry.selection } : {}),
          comments: entry.comments.map(({ value }) => value),
          markersVisible: entry.markersVisible,
          previewOriginal: entry.previewOriginal,
        }
      : undefined;
  }

  options(
    contents: WebContents,
    value: {
      markersVisible?: boolean | undefined;
      previewOriginal?: boolean | undefined;
    },
  ): void {
    const entry = this.entries.get(contents);
    if (!entry) throw new Error("Browser annotation unavailable");
    entry.assertCurrent();
    if (value.markersVisible !== undefined)
      entry.markersVisible = value.markersVisible;
    if (value.previewOriginal !== undefined)
      entry.previewOriginal = value.previewOriginal;
    this.sync(contents, entry);
    entry.changed();
  }

  style(
    contents: WebContents,
    token: string,
    property: string,
    value: string,
  ): void {
    const entry = this.entries.get(contents);
    if (
      !entry?.selection ||
      entry.token !== token ||
      entry.selection.mode !== "element"
    )
      throw new Error("Browser annotation expired");
    entry.assertCurrent();
    const changes = entry.selection.styleChanges ?? [];
    const existing = changes.find((item) => item.property === property);
    const previousValue =
      existing?.previousValue ?? entry.selection.styles?.[property] ?? "";
    entry.selection.styleChanges = [
      ...changes.filter((item) => item.property !== property),
      { property, previousValue, value },
    ];
    contents.send("browser:annotation-style", { token, property, value });
  }

  async refreshCapture(contents: WebContents, token: string): Promise<void> {
    const entry = this.entries.get(contents);
    if (!entry?.selection || entry.token !== token)
      throw new Error("Browser annotation expired");
    if (!entry.selection.styleChanges?.length) return;
    await new Promise<void>((resolve, reject) => {
      let finished = false;
      const timer = setTimeout(
        () => finish(new Error("Capture timed out")),
        3000,
      );
      const finish = (error?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        contents.ipc.removeListener("browser:annotation-capture-ready", ready);
        if (!contents.isDestroyed())
          contents.send("browser:annotation-captured", { token });
        error ? reject(error) : resolve();
      };
      const ready = (
        event: Electron.IpcMainEvent,
        data: { token?: unknown },
      ) => {
        if (
          event.sender !== contents ||
          event.senderFrame !== contents.mainFrame ||
          data?.token !== token
        )
          return;
        void (async () => {
          try {
            if (
              this.entries.get(contents) !== entry ||
              entry.token !== token ||
              !entry.selection
            )
              throw new Error("Browser annotation expired");
            entry.assertCurrent();
            const { bounds, viewport } = entry.selection;
            const x = Math.max(0, bounds.x),
              y = Math.max(0, bounds.y);
            const width = Math.min(viewport.width, bounds.x + bounds.width) - x;
            const height =
              Math.min(viewport.height, bounds.y + bounds.height) - y;
            if (width < 2 || height < 2)
              throw new Error("Selection is outside the viewport");
            const image = await contents.capturePage({ x, y, width, height });
            if (
              finished ||
              image.isEmpty() ||
              this.entries.get(contents) !== entry ||
              entry.token !== token ||
              !entry.selection ||
              contents.getURL() !== entry.url
            )
              throw new Error("Capture failed");
            const size = image.getSize();
            const scale = Math.min(1, 1920 / Math.max(size.width, size.height));
            const result =
              scale < 1
                ? image.resize({
                    width: Math.max(1, Math.round(size.width * scale)),
                    height: Math.max(1, Math.round(size.height * scale)),
                  })
                : image;
            const buffer = result.toPNG();
            if (buffer.length > 25 * 1024 * 1024)
              throw new Error("Capture too large");
            entry.image = buffer;
            entry.selection.screenshot = result.toDataURL();
            finish();
          } catch (error) {
            finish(
              error instanceof Error ? error : new Error("Capture failed"),
            );
          }
        })();
      };
      contents.ipc.on("browser:annotation-capture-ready", ready);
      contents.send("browser:annotation-capture", { token });
    });
  }

  /** Read the captured attachment without consuming the pending selection. */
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
    return { selection, image: entry.image };
  }

  save(
    contents: WebContents,
    token: string,
    comment: string,
  ): PageAnnotationComment | undefined {
    const entry = this.entries.get(contents);
    if (!entry?.selection || !entry.image || !this.take(contents, token))
      return;
    const body = comment.trim().slice(0, 20000);
    if (!body) return;
    const existing = entry.selection.commentId
      ? entry.comments.findIndex(
          ({ value }) => value.id === entry.selection!.commentId,
        )
      : -1;
    if (existing < 0 && entry.comments.length >= 20)
      throw new Error("每个页面最多添加 20 条批注");
    const value: PageAnnotationComment = {
      ...entry.selection,
      id: existing < 0 ? randomUUID() : entry.comments[existing]!.value.id,
      number: existing < 0 ? entry.comments.length + 1 : existing + 1,
      comment: body,
    };
    delete value.commentId;
    const saved = { value, image: entry.image };
    if (existing < 0) entry.comments.push(saved);
    else entry.comments[existing] = saved;
    delete entry.selection;
    delete entry.image;
    entry.token = randomUUID();
    entry.mode = "element";
    entry.selecting = true;
    this.sync(contents, entry);
    entry.changed();
    return value;
  }

  edit(contents: WebContents, id: string): PageAnnotationSelection | undefined {
    const entry = this.entries.get(contents);
    if (!entry || contents.isDestroyed() || contents.getURL() !== entry.url)
      return;
    entry.assertCurrent();
    const saved = entry.comments.find(({ value }) => value.id === id);
    if (!saved) return;
    entry.token = randomUUID();
    entry.selecting = false;
    entry.image = saved.image;
    entry.selection = { ...saved.value, token: entry.token, commentId: id };
    this.sync(contents, entry);
    entry.changed();
    return entry.selection;
  }

  remove(contents: WebContents, id: string): boolean {
    const entry = this.entries.get(contents);
    if (!entry) return false;
    entry.assertCurrent();
    const index = entry.comments.findIndex(({ value }) => value.id === id);
    if (index < 0) return false;
    entry.comments.splice(index, 1);
    entry.comments.forEach(({ value }, number) => {
      value.number = number + 1;
    });
    if (entry.selection?.commentId === id) {
      delete entry.selection;
      delete entry.image;
      entry.selecting = false;
      entry.token = randomUUID();
    }
    this.sync(contents, entry);
    entry.changed();
    return true;
  }

  forget(contents: WebContents, ids: readonly string[]): void {
    const entry = this.entries.get(contents);
    if (!entry) return;
    entry.assertCurrent();
    const removed = new Set(ids);
    entry.comments = entry.comments.filter(
      ({ value }) => !removed.has(value.id),
    );
    entry.comments.forEach(({ value }, number) => {
      value.number = number + 1;
    });
    if (entry.selection?.commentId && removed.has(entry.selection.commentId)) {
      this.cancel(contents);
      return;
    }
    if (!entry.comments.length && !entry.selection) {
      this.cancel(contents);
      return;
    }
    this.sync(contents, entry);
    entry.changed();
  }

  cancel(contents: WebContents): void {
    const entry = this.entries.get(contents);
    if (!entry) return;
    entry.token = randomUUID();
    entry.selecting = false;
    entry.previewOriginal = false;
    delete entry.selection;
    delete entry.image;
    this.sync(contents, entry);
    entry.changed();
  }

  dispose(contents: WebContents): void {
    const entry = this.entries.get(contents);
    this.entries.delete(contents);
    entry?.detach();
    if (entry && !contents.isDestroyed())
      contents.send("browser:annotation-mode", null);
  }

  private sync(contents: WebContents, entry: Entry): void {
    if (!contents.isDestroyed())
      contents.send("browser:annotation-mode", {
        token: entry.token,
        mode: entry.mode,
        selecting: entry.selecting,
        markersVisible: entry.markersVisible,
        previewOriginal: entry.previewOriginal,
        selection: entry.selection
          ? this.overlaySelection(entry.selection)
          : undefined,
        comments: entry.comments.map(({ value }) => ({
          ...this.overlaySelection(value),
          id: value.id,
          number: value.number,
          url: value.url,
        })),
      });
  }

  private overlaySelection(selection: PageAnnotationSelection) {
    return {
      mode: selection.mode,
      bounds: selection.bounds,
      scroll: selection.scroll,
      ...(selection.selector ? { selector: selection.selector } : {}),
      ...(selection.styleChanges
        ? { styleChanges: selection.styleChanges }
        : {}),
    };
  }

  private readBounds(value: unknown): Bounds | undefined {
    if (!value || typeof value !== "object") return;
    const box = value as Record<string, unknown>;
    if (
      ![box.x, box.y, box.width, box.height].every(
        (item) => typeof item === "number" && Number.isFinite(item),
      )
    )
      return;
    return {
      x: Math.floor(box.x as number),
      y: Math.floor(box.y as number),
      width: Math.ceil(box.width as number),
      height: Math.ceil(box.height as number),
    };
  }
}
