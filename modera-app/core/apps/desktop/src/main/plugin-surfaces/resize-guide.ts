import { placeNativeView } from "./native-view-layers";
import { BrowserWindow, WebContentsView } from "electron";
import type { PluginResizeGuideBounds } from "@modera/contracts";

const GUIDE_WIDTH = 16;
const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{width:100%;height:100%;margin:0;overflow:hidden;background:transparent}
body{display:grid;place-items:center;--guide:#4f7cff}
.halo{position:relative;width:100%;height:100%;display:flex;justify-content:center;filter:drop-shadow(0 0 5px color-mix(in srgb,var(--guide) 75%,transparent))}
.line{position:relative;width:2px;height:100%;overflow:hidden;border-radius:999px;background:linear-gradient(180deg,color-mix(in srgb,var(--guide) 70%,white),var(--guide) 45%,color-mix(in srgb,var(--guide) 72%,#925cff));box-shadow:0 0 0 1px color-mix(in srgb,var(--guide) 20%,transparent),0 0 12px var(--guide);animation:breathe 1.5s ease-in-out infinite}
.line:before{content:"";position:absolute;inset:-18% 0 auto;height:18%;background:linear-gradient(180deg,transparent,#fff,transparent);animation:travel 1.25s cubic-bezier(.4,0,.2,1) infinite}
.line:after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,#fff8,transparent);animation:shimmer 1.1s ease-in-out infinite alternate}
@keyframes breathe{50%{box-shadow:0 0 0 2px color-mix(in srgb,var(--guide) 18%,transparent),0 0 15px var(--guide)}}
@keyframes travel{to{transform:translateY(650%)}}
@keyframes shimmer{to{opacity:.38}}
@media(prefers-reduced-motion:reduce){.line,.line:before,.line:after{animation:none}}
</style></head><body data-modera-resize-guide><div class="halo"><div class="line"></div></div></body></html>`;
const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

interface GuideEntry {
  view: WebContentsView;
  active: boolean;
  accent?: string;
}

/** A native overlay is required because WebContentsViews always paint above the host DOM. */
export class ResizeGuideService {
  private entries = new Map<BrowserWindow, GuideEntry>();

  show(parent: BrowserWindow, bounds: PluginResizeGuideBounds | null): void {
    if (parent.isDestroyed()) return;
    const entry = bounds ? this.get(parent) : this.entries.get(parent);
    if (!entry) return;
    if (!bounds) {
      entry.active = false;
      entry.view.setVisible(false);
      return;
    }
    const [parentWidth = 0, parentHeight = 0] = parent.getContentSize();
    const height = Math.max(
      1,
      Math.min(bounds.height, parentHeight - bounds.y),
    );
    const x = Math.max(
      0,
      Math.min(parentWidth - GUIDE_WIDTH, bounds.x - GUIDE_WIDTH / 2),
    );
    entry.view.setBounds({ x, y: bounds.y, width: GUIDE_WIDTH, height });
    if (!entry.active) {
      parent.contentView.removeChildView(entry.view);
      placeNativeView(parent, entry.view, "guide");
      entry.active = true;
    }
    entry.view.setVisible(true);
    if (bounds.accent && entry.accent !== bounds.accent) {
      entry.accent = bounds.accent;
      void entry.view.webContents
        .executeJavaScript(
          `document.body.style.setProperty('--guide',${JSON.stringify(bounds.accent)})`,
        )
        .catch(() => {
          delete entry.accent;
        });
    }
  }

  dispose(): void {
    for (const [parent, entry] of this.entries) {
      if (!parent.isDestroyed()) parent.contentView.removeChildView(entry.view);
      if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
    }
    this.entries.clear();
  }

  private get(parent: BrowserWindow): GuideEntry {
    const current = this.entries.get(parent);
    if (current) return current;
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    view.setBackgroundColor("#00000000");
    view.setVisible(false);
    placeNativeView(parent, view, "guide");
    void view.webContents.loadURL(url).catch(() => {});
    const entry = { view, active: false };
    this.entries.set(parent, entry);
    parent.once("closed", () => {
      this.entries.delete(parent);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    });
    return entry;
  }
}
