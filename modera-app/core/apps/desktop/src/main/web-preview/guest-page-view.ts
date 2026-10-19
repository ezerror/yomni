import type { Rectangle, WebContents } from "electron";

/** Common page operations; legacy isolated HTML surfaces keep their native adapter. */
export interface PageView {
  readonly webContents: WebContents;
  getVisible(): boolean;
  setVisible(visible: boolean): void;
  getBounds(): Rectangle;
  setBounds(bounds: Rectangle): void;
}

/** A guest lives in one stable host DOM element, even when its owning tab changes. */
export class GuestPageView implements PageView {
  contents?: WebContents;
  url = "";
  private full = false;
  get fullscreen() {
    return this.full;
  }
  set fullscreen(value: boolean) {
    if (value !== this.full) {
      this.full = value;
      this.changed();
    }
  }
  private visible = false;
  private bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
  private resolve!: (contents: WebContents) => void;
  private reject!: (error: Error) => void;
  private readonly attached = new Promise<WebContents>((resolve, reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });
  constructor(
    readonly partition: string,
    readonly bootstrap: string,
    private changed: () => void,
  ) {
    // Closing a page before its first consumer is normal, not an unhandled rejection.
    void this.attached.catch(() => {});
  }
  get webContents(): WebContents {
    if (!this.contents) throw new Error("Browser page is not attached");
    return this.contents;
  }
  async ready(): Promise<WebContents> {
    const contents = await this.attached;
    if (contents.isDestroyed()) throw new Error("Browser page closed");
    return contents;
  }
  bind(contents: WebContents): void {
    if (this.contents) throw new Error("Browser page already attached");
    this.contents = contents;
    this.resolve(contents);
  }
  getVisible() {
    return this.visible;
  }
  setVisible(value: boolean) {
    if (this.visible === value) return;
    this.visible = value;
    this.changed();
  }
  getBounds() {
    return this.bounds;
  }
  setBounds(value: Rectangle) {
    if (
      Object.keys(value).every(
        (key) =>
          value[key as keyof Rectangle] === this.bounds[key as keyof Rectangle],
      )
    )
      return;
    this.bounds = value;
    this.changed();
  }
  backgroundColor = "transparent";
  setBackgroundColor(color: string) {
    if (this.backgroundColor === color) return;
    this.backgroundColor = color;
    this.changed();
  }
  dispose() {
    this.reject(new Error("Browser page closed"));
  }
}
