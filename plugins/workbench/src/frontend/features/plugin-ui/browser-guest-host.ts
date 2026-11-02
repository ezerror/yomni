import { applicationPlatform } from "@anypal/plugin-sdk/application";
import type { BrowserGuestSnapshot } from "@anypal/contracts";

/** One stable DOM element per guest. React tab switches and ownership transfers never reparent it. */
export function mountBrowserGuests(): () => void {
  const pages = new Map<string, HTMLElement>();
  let revision = -1;
  let alive = true;
  const apply = (snapshot: BrowserGuestSnapshot) => {
    if (!alive || snapshot.revision < revision) return;
    revision = snapshot.revision;
    const live = new Set(snapshot.pages.map((page) => page.id));
    for (const [id, element] of pages)
      if (!live.has(id)) {
        element.remove();
        pages.delete(id);
      }
    for (const page of snapshot.pages) {
      let element = pages.get(page.id);
      if (!element) {
        element = document.createElement("webview");
        element.setAttribute("partition", page.partition);
        element.setAttribute("src", page.src);
        element.setAttribute("allowpopups", "");
        const guest = element as HTMLElement & { getWebContentsId(): number };
        element.addEventListener(
          "dom-ready",
          () => {
            void applicationPlatform()
              .browserGuests.attach(page.id, guest.getWebContentsId())
              .catch((error) =>
                console.warn("Browser guest attachment declined", error),
              );
          },
          { once: true },
        );
        element.setAttribute(
          "aria-label",
          document.documentElement.lang.startsWith("zh")
            ? "网页内容"
            : "Web page",
        );
        Object.assign(element.style, {
          position: "fixed",
          zIndex: "30",
          display: "flex",
          border: "0",
          background: "transparent",
        });
        pages.set(page.id, element);
        document.body.append(element);
      }
      // src and partition are immutable. Navigation is always a checked host command.
      const { x, y, width, height } = page.bounds;
      Object.assign(element.style, {
        background: page.backgroundColor ?? "transparent",
        left: `${x}px`,
        top: `${y}px`,
        width: `${width}px`,
        height: `${height}px`,
        visibility: page.visible ? "visible" : "hidden",
        pointerEvents: page.visible ? "auto" : "none",
        zIndex: page.fullscreen ? "100" : "30",
      });
      element.inert = !page.visible;
      element.setAttribute("aria-hidden", String(!page.visible));
    }
  };
  const stop = applicationPlatform().browserGuests.onChanged(apply);
  void applicationPlatform()
    .browserGuests.list()
    .then(apply)
    .catch(() => {});
  return () => {
    alive = false;
    stop();
    for (const element of pages.values()) element.remove();
    pages.clear();
  };
}
