import type { WebContents } from "electron";
import { GuestPageView, type PageView } from "./guest-page-view";
import type { WebPreviewCommand } from "@anypal/contracts";

type DeviceCommand = Extract<WebPreviewCommand, { type: "device" }>;
/** Electron's device APIs require an initialized RenderWidgetHostView, not merely a live WebContents. */
export class PageDevice {
  private ready = false;
  private applied = false;
  private last = "";
  private requested: DeviceCommand | undefined;
  constructor(
    private view: PageView,
    private assert: () => void,
  ) {}

  configure(value: DeviceCommand) {
    this.assert();
    this.requested = value;
    this.flush();
  }
  navigating() {
    this.ready = false;
    this.last = "";
  }
  documentReady() {
    this.ready = true;
    this.flush();
  }
  crashed() {
    this.navigating();
    this.applied = false;
  }
  flush() {
    const value = this.requested;
    if (this.view instanceof GuestPageView && !this.view.contents) return;
    const wc: WebContents = this.view.webContents;
    if (
      !value ||
      !this.ready ||
      wc.isDestroyed() ||
      wc.isCrashed() ||
      !this.view.getVisible()
    )
      return;
    // Disabling an untouched blank page is unnecessary and unsafe before its native view exists.
    if (!value.enabled && !this.applied) return;
    this.assert();
    const key = JSON.stringify(value);
    if (key === this.last) return;
    if (value.enabled)
      wc.enableDeviceEmulation({
        screenPosition: value.mobile ? "mobile" : "desktop",
        screenSize: { width: value.width, height: value.height },
        viewPosition: { x: 0, y: 0 },
        deviceScaleFactor: 0,
        viewSize: { width: value.width, height: value.height },
        scale: value.scale,
      });
    else wc.disableDeviceEmulation();
    this.applied = value.enabled;
    this.last = key;
  }
}
