import { ipcRenderer } from "electron";

/** Isolated preload UI: the document receives no callable host capability. */
export function installBrowserAnnotations(): void {
  if (window !== window.top) return;
  let cleanup: (() => void) | undefined;
  ipcRenderer.on("browser:annotation-mode", (_event, request: unknown) => {
    cleanup?.();
    if (!request || typeof request !== "object") return;
    const { token, mode } = request as { token?: unknown; mode?: unknown };
    if (
      typeof token !== "string" ||
      !["element", "region"].includes(String(mode))
    )
      return;
    const root = document.createElement("div");
    root.style.cssText =
      "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:auto;cursor:crosshair";
    const shadow = root.attachShadow({ mode: "closed" });
    const highlight = document.createElement("div");
    highlight.style.cssText =
      "position:fixed;box-sizing:border-box;border:1px solid #3b82f6;background:rgba(59,130,246,.14);pointer-events:none";
    shadow.append(highlight);
    document.documentElement.append(root);
    let origin: { x: number; y: number } | undefined;
    let bounds:
      { x: number; y: number; width: number; height: number } | undefined;
    let target: Element | undefined;
    const paint = () => {
      if (!bounds) return;
      Object.assign(highlight.style, {
        left: `${bounds.x}px`,
        top: `${bounds.y}px`,
        width: `${bounds.width}px`,
        height: `${bounds.height}px`,
      });
    };
    const stop = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const move = (event: PointerEvent) => {
      if (!event.isTrusted) return;
      stop(event);
      if (mode === "region") {
        if (!origin) return;
        const x = Math.max(0, Math.min(innerWidth, event.clientX));
        const y = Math.max(0, Math.min(innerHeight, event.clientY));
        bounds = {
          x: Math.min(origin.x, x),
          y: Math.min(origin.y, y),
          width: Math.abs(x - origin.x),
          height: Math.abs(y - origin.y),
        };
      } else {
        root.style.pointerEvents = "none";
        target =
          document.elementFromPoint(event.clientX, event.clientY) ?? undefined;
        root.style.pointerEvents = "auto";
        if (!target || target === root) return;
        const rect = target.getBoundingClientRect();
        const x = Math.max(0, rect.left),
          y = Math.max(0, rect.top);
        bounds = {
          x,
          y,
          width: Math.max(0, Math.min(innerWidth, rect.right) - x),
          height: Math.max(0, Math.min(innerHeight, rect.bottom) - y),
        };
      }
      paint();
    };
    const down = (event: PointerEvent) => {
      if (!event.isTrusted || event.button !== 0) return;
      origin = { x: event.clientX, y: event.clientY };
      move(event);
    };
    const up = (event: PointerEvent) => {
      if (!event.isTrusted || event.button !== 0 || !origin) return;
      move(event);
      const box = bounds;
      const selected =
        mode === "element"
          ? [
              target?.getAttribute("aria-label"),
              target?.getAttribute("alt"),
              target?.textContent,
            ]
              .filter(Boolean)
              .join("\n")
              .trim()
              .slice(0, 6000)
          : "";
      const context = document.body?.innerText.slice(0, 6000) ?? "";
      const text = [selected, context ? `Document context:\n${context}` : ""]
        .filter(Boolean)
        .join("\n\n");
      let selector: string | undefined;
      if (target) {
        const path: string[] = [];
        for (
          let element: Element | null = target;
          element && path.length < 12;
          element = element.parentElement
        ) {
          if (element.id) {
            path.unshift(`#${CSS.escape(element.id)}`);
            break;
          }
          const siblings = element.parentElement
            ? Array.from(element.parentElement.children).filter(
                (child) => child.tagName === element!.tagName,
              )
            : [];
          path.unshift(
            `${element.localName}${siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(element) + 1})` : ""}`,
          );
        }
        selector = path.join(" > ");
      }
      cleanup?.();
      // pointerup is followed by click; consume that activation after removing
      // the overlay so selecting a link cannot also navigate the page.
      const swallowClick = (activation: MouseEvent) => {
        if (!activation.isTrusted) return;
        stop(activation);
        window.removeEventListener("click", swallowClick, true);
      };
      window.addEventListener("click", swallowClick, true);
      window.setTimeout(
        () => window.removeEventListener("click", swallowClick, true),
        250,
      );
      if (!box || box.width < 2 || box.height < 2) {
        ipcRenderer.send("browser:annotation-selection", {
          token,
          cancelled: true,
        });
        return;
      }
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          ipcRenderer.send("browser:annotation-selection", {
            token,
            mode,
            bounds: box,
            viewport: { width: innerWidth, height: innerHeight },
            text,
            selector,
          }),
        ),
      );
    };
    const key = (event: KeyboardEvent) => {
      if (!event.isTrusted || event.key !== "Escape") return;
      stop(event);
      cleanup?.();
      ipcRenderer.send("browser:annotation-selection", {
        token,
        cancelled: true,
      });
    };
    const block = (event: Event) => {
      if (event.isTrusted) stop(event);
    };
    cleanup = () => {
      root.remove();
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("click", block, true);
      window.removeEventListener("auxclick", block, true);
      cleanup = undefined;
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("click", block, true);
    window.addEventListener("auxclick", block, true);
  });
}
