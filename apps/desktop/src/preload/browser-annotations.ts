import { ipcRenderer } from "electron";

type Box = { x: number; y: number; width: number; height: number };
type Selection = {
  mode: "element" | "region";
  bounds: Box;
  selector?: string;
  text?: string;
  scroll?: { x: number; y: number };
  styles?: Record<string, string>;
  styleChanges?: { property: string; value: string }[];
};
type SavedComment = Selection & { id: string; number: number; url: string };

/** Closed shadow UI exposes no callable host capability to the webpage. */
export function installBrowserAnnotations(): void {
  if (window !== window.top) return;
  let cleanup: (() => void) | undefined;
  let captured: ((token: string) => void) | undefined;
  ipcRenderer.on(
    "browser:annotation-captured",
    (_event, data: { token?: unknown }) => {
      if (typeof data?.token === "string") captured?.(data.token);
    },
  );
  ipcRenderer.on("browser:annotation-mode", (_event, request: unknown) => {
    cleanup?.();
    if (!request || typeof request !== "object") return;
    const state = request as {
      token?: unknown;
      mode?: unknown;
      selecting?: boolean;
      markersVisible?: boolean;
      previewOriginal?: boolean;
      selection?: Selection;
      comments?: SavedComment[];
    };
    if (
      typeof state.token !== "string" ||
      (state.mode !== "element" && state.mode !== "region")
    )
      return;
    const token = state.token;
    const mode = state.mode;
    let selecting = state.selecting !== false;
    let pending = state.selection;
    let suspended = false;
    let swallowActivation = false;
    let origin: { x: number; y: number } | undefined;
    let bounds: Box | undefined = pending?.bounds;
    let target: Element | undefined;
    let region = pending?.mode === "region";
    let frame: number | undefined;
    const properties = [
      "font-family",
      "font-size",
      "font-weight",
      "line-height",
      "color",
      "background-color",
      "opacity",
      "border-radius",
      "border-color",
      "border-width",
      "width",
      "height",
      "padding",
      "margin",
      "gap",
    ];
    const original = new Map<string, { value: string; priority: string }>();
    let styled: HTMLElement | SVGElement | undefined;
    const apply = (
      element: Element | undefined,
      property: string,
      value: string,
    ) => {
      if (
        !(element instanceof HTMLElement || element instanceof SVGElement) ||
        !properties.includes(property)
      )
        return;
      styled = element;
      if (!original.has(property))
        original.set(property, {
          value: element.style.getPropertyValue(property),
          priority: element.style.getPropertyPriority(property),
        });
      element.style.setProperty(property, value);
    };
    const root = document.createElement("div");
    root.style.cssText =
      "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none";
    const shadow = root.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      .box{position:fixed;box-sizing:border-box;border:2px solid #0069fb;background:rgba(0,105,251,.03);box-shadow:inset 0 0 0 1px #ffffff47;pointer-events:none}
      .region{border-style:dashed}
      .pin{all:initial;position:fixed;width:26px;height:26px;transform:translate(0,-100%);cursor:pointer;pointer-events:auto;color:white;display:grid;place-items:center;font:700 11px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
      .pin svg{position:absolute;inset:0;width:26px;height:26px}
      .pin span{position:relative;pointer-events:none}
      .pin:hover{scale:1.08;transform-origin:bottom left}
      .pin:focus-visible{outline:2px solid #0069fb;outline-offset:2px}
    `;
    const bubble =
      '<svg viewBox="0 0 26 26" aria-hidden="true"><path d="M13 .825a12.175 12.175 0 0 1 0 24.35H3a2.175 2.175 0 0 1-2.175-2.175V13A12.175 12.175 0 0 1 13 .825Z" fill="#339cff" stroke="white" stroke-width="1.65"/></svg>';
    const highlight = document.createElement("div");
    highlight.className = "box";
    highlight.hidden = !bounds;
    const pins = document.createElement("div");
    shadow.append(style, highlight, pins);
    document.documentElement.append(root);
    const cursorStyle = document.createElement("style");
    // A native cursor stays attached to the OS pointer across the guest boundary.
    // A DOM cursor can be stranded when a host overlay receives the next event.
    const cursorSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 26 26"><path d="M13 .825a12.175 12.175 0 0 1 0 24.35H3a2.175 2.175 0 0 1-2.175-2.175V13A12.175 12.175 0 0 1 13 .825Z" fill="#339cff" stroke="white" stroke-width="1.65"/></svg>`;
    cursorStyle.textContent = `html,body,body *{cursor:url("data:image/svg+xml,${encodeURIComponent(cursorSvg)}") 1 25,crosshair!important}`;
    const updateCursorMode = () => {
      if (selecting && !pending && !suspended)
        document.documentElement.append(cursorStyle);
      else cursorStyle.remove();
    };
    const lookup = (selector?: string): Element | undefined => {
      if (!selector) return;
      try {
        return document.querySelector(selector) ?? undefined;
      } catch {
        return;
      }
    };
    const styleMessage = (
      _event: Electron.IpcRendererEvent,
      data: { token?: string; property?: string; value?: string },
    ) => {
      if (
        data.token !== token ||
        !pending ||
        pending.mode !== "element" ||
        typeof data.property !== "string" ||
        typeof data.value !== "string"
      )
        return;
      apply(target ?? lookup(pending.selector), data.property, data.value);
      schedule();
    };
    const captureMessage = (
      _event: Electron.IpcRendererEvent,
      data: { token?: string },
    ) => {
      if (data.token !== token || !pending) return;
      root.style.visibility = "hidden";
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (root.isConnected)
            ipcRenderer.send("browser:annotation-capture-ready", { token });
        }),
      );
    };
    ipcRenderer.on("browser:annotation-style", styleMessage);
    ipcRenderer.on("browser:annotation-capture", captureMessage);
    if (!state.previewOriginal && pending?.mode === "element")
      for (const change of pending.styleChanges ?? [])
        apply(lookup(pending.selector), change.property, change.value);
    const liveBounds = (selection: Selection): Box => {
      const element =
        selection.mode === "element" ? lookup(selection.selector) : undefined;
      if (element) {
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }
      return {
        ...selection.bounds,
        x: selection.bounds.x + (selection.scroll?.x ?? 0) - scrollX,
        y: selection.bounds.y + (selection.scroll?.y ?? 0) - scrollY,
      };
    };
    const paint = () => {
      highlight.hidden = !bounds || suspended || state.previewOriginal === true;
      if (!bounds) return;
      highlight.className = `box${region ? " region" : ""}`;
      Object.assign(highlight.style, {
        left: `${bounds.x}px`,
        top: `${bounds.y}px`,
        width: `${bounds.width}px`,
        height: `${bounds.height}px`,
      });
    };
    const renderPins = () => {
      pins.replaceChildren();
      if (
        (!selecting && !pending) ||
        state.markersVisible === false ||
        state.previewOriginal === true
      )
        return;
      for (const comment of state.comments ?? []) {
        if (comment.url !== location.href) continue;
        const box = liveBounds(comment);
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "pin";
        pin.setAttribute("aria-label", `编辑批注 ${comment.number}`);
        pin.style.left = `${box.x}px`;
        pin.style.top = `${box.y}px`;
        pin.hidden =
          box.y + box.height < 0 ||
          box.y > innerHeight ||
          box.x + box.width < 0 ||
          box.x > innerWidth;
        pin.innerHTML = `${bubble}<span>${comment.number}</span>`;
        pin.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          ipcRenderer.send("browser:annotation-selection", {
            token,
            commentId: comment.id,
          });
        });
        pins.append(pin);
      }
    };
    const position = () => {
      frame = undefined;
      renderPins();
      if (pending) {
        bounds = liveBounds(pending);
        paint();
        ipcRenderer.send("browser:annotation-selection", {
          token,
          positionOnly: true,
          bounds,
          viewport: { width: innerWidth, height: innerHeight },
        });
      }
    };
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(position);
    };
    const stop = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const active = (event: Event) =>
      selecting &&
      !pending &&
      !suspended &&
      event.isTrusted &&
      event.target !== root;
    const elementAt = (x: number, y: number) => {
      let element = document.elementFromPoint(x, y);
      while (element?.shadowRoot) {
        const inner = element.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === element) break;
        element = inner;
      }
      return element && element !== root ? element : undefined;
    };
    const leave = () => {
      origin = undefined;
      if (!pending) {
        bounds = undefined;
        target = undefined;
        region = false;
        paint();
      }
    };
    const move = (event: PointerEvent) => {
      if (!active(event)) return;
      if (
        event.clientX < 0 ||
        event.clientX >= innerWidth ||
        event.clientY < 0 ||
        event.clientY >= innerHeight
      ) {
        leave();
        return;
      }
      stop(event);
      const x = Math.max(0, Math.min(innerWidth, event.clientX));
      const y = Math.max(0, Math.min(innerHeight, event.clientY));
      region =
        mode === "region" ||
        (region && !!origin) ||
        (!!origin && Math.hypot(x - origin.x, y - origin.y) >= 4);
      if (region && origin)
        bounds = {
          x: Math.min(origin.x, x),
          y: Math.min(origin.y, y),
          width: Math.abs(x - origin.x),
          height: Math.abs(y - origin.y),
        };
      else {
        target = elementAt(x, y);
        if (!target) {
          bounds = undefined;
          paint();
          return;
        }
        const rect = target.getBoundingClientRect();
        const left = Math.max(0, rect.left),
          top = Math.max(0, rect.top);
        bounds = {
          x: left,
          y: top,
          width: Math.max(0, Math.min(innerWidth, rect.right) - left),
          height: Math.max(0, Math.min(innerHeight, rect.bottom) - top),
        };
      }
      paint();
    };
    const down = (event: PointerEvent) => {
      if (!active(event) || event.button !== 0) return;
      origin = { x: event.clientX, y: event.clientY };
      region = mode === "region";
      move(event);
    };
    const up = (event: PointerEvent) => {
      if (!active(event) || event.button !== 0 || !origin) return;
      move(event);
      origin = undefined;
      if (!bounds || bounds.width < 2 || bounds.height < 2) return;
      let selector: string | undefined;
      if (!region && target) {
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
        // Document selectors cannot resolve a target inside a shadow root.
        if (target.getRootNode() === document) selector = path.join(" > ");
      }
      const selected = !region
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
      pending = {
        mode: region ? "region" : "element",
        bounds,
        ...(selector ? { selector } : {}),
        text: [selected, context ? `Document context:\n${context}` : ""]
          .filter(Boolean)
          .join("\n\n"),
        scroll: { x: scrollX, y: scrollY },
        ...(!region && target
          ? {
              styles: Object.fromEntries(
                properties.map((property) => [
                  property,
                  getComputedStyle(target!).getPropertyValue(property),
                ]),
              ),
            }
          : {}),
      };
      selecting = false;
      swallowActivation = true;
      window.setTimeout(() => {
        swallowActivation = false;
      }, 250);
      updateCursorMode();
      // Hide every annotation layer for two paints before trusted host capture.
      root.style.visibility = "hidden";
      const capturedSelection = pending;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (root.isConnected)
            ipcRenderer.send("browser:annotation-selection", {
              token,
              ...capturedSelection,
              viewport: { width: innerWidth, height: innerHeight },
            });
        }),
      );
    };
    const key = (event: KeyboardEvent) => {
      if (!event.isTrusted || event.target === root) return;
      if (event.code === "Space" && selecting && !pending) {
        stop(event);
        suspended = event.type === "keydown";
        origin = undefined;
        updateCursorMode();
        paint();
        return;
      }
      if (
        event.key !== "Escape" ||
        event.type !== "keydown" ||
        (!selecting && !pending)
      )
        return;
      stop(event);
      ipcRenderer.send("browser:annotation-selection", {
        token,
        cancelled: true,
      });
    };
    const block = (event: Event) => {
      if (event.isTrusted && swallowActivation) {
        swallowActivation = false;
        stop(event);
        return;
      }
      if (active(event)) stop(event);
    };
    const blur = () => {
      suspended = false;
      leave();
      updateCursorMode();
    };
    captured = (value) => {
      if (value === token) {
        root.style.visibility = "";
        paint();
        renderPins();
      }
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(document.documentElement);
    cleanup = () => {
      observer.disconnect();
      ipcRenderer.removeListener("browser:annotation-style", styleMessage);
      ipcRenderer.removeListener("browser:annotation-capture", captureMessage);
      if (styled)
        for (const [property, previous] of original) {
          if (previous.value)
            styled.style.setProperty(
              property,
              previous.value,
              previous.priority,
            );
          else styled.style.removeProperty(property);
        }
      if (frame !== undefined) cancelAnimationFrame(frame);
      root.remove();
      cursorStyle.remove();
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("click", block, true);
      window.removeEventListener("auxclick", block, true);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("blur", blur);
      captured = undefined;
      cleanup = undefined;
    };
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("click", block, true);
    window.addEventListener("auxclick", block, true);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    window.addEventListener("blur", blur);
    updateCursorMode();
    paint();
    renderPins();
  });
}
