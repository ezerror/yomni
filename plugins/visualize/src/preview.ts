/** Executed only inside the same sandboxed preview document as generated code. */
export function inspectVisualizationPreview() {
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      box.width > 0 &&
      box.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden"
    );
  };
  const label = (element: Element) =>
    (
      element.getAttribute("aria-label") ||
      (element as HTMLInputElement).labels?.[0]?.textContent ||
      element.textContent ||
      element.id
    )
      .trim()
      .slice(0, 160);
  const warnings: string[] = [];
  const graphics = [...document.querySelectorAll("canvas,svg")]
    .slice(0, 40)
    .map((element) => {
      const box = element.getBoundingClientRect();
      const displayed = visible(element);
      if (
        element.tagName.toLowerCase() === "canvas" &&
        element.closest("svg") &&
        !element.closest("foreignObject")
      )
        warnings.push(
          `Canvas #${element.id || "(unnamed)"} is inside SVG without foreignObject and cannot be displayed. Put Canvas in an HTML container or draw with SVG.`,
        );
      if (element.tagName.toLowerCase() === "canvas" && !displayed)
        warnings.push(
          `Canvas #${element.id || "(unnamed)"} is hidden or has zero dimensions. Check its own and ancestor display styles.`,
        );
      return {
        tag: element.tagName.toLowerCase(),
        id: element.id,
        visible: displayed,
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
    });
  const controls = [
    ...document.querySelectorAll("input,select,textarea,button"),
  ]
    .filter(visible)
    .slice(0, 40)
    .map((element) => ({
      tag: element.tagName.toLowerCase(),
      id: element.id,
      type: element.getAttribute("type"),
      label: label(element),
      value: "value" in element ? String(element.value).slice(0, 300) : "",
      disabled: (element as HTMLButtonElement).disabled,
    }));
  const preview = (
    window as unknown as {
      __yomniVisualizationPreview?: {
        savedStates: number;
        followUps: unknown[];
        errors: string[];
      };
    }
  ).__yomniVisualizationPreview;
  const state = (
    window as unknown as {
      openai?: { widgetState?: { modelContent?: unknown } | null };
    }
  ).openai?.widgetState;
  return {
    text: document.body.innerText.slice(0, 4000),
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    controls,
    graphics,
    warnings: [...new Set(warnings)],
    savedStates: preview?.savedStates ?? 0,
    modelContent: state?.modelContent ?? null,
    followUpRequests: preview?.followUps ?? [],
    runtimeErrors: preview?.errors ?? [],
  };
}

export interface VisualizationPreviewAction {
  selector: string;
  type: "input" | "click";
  value?: string;
}
export function interactWithVisualization(action: VisualizationPreviewAction) {
  const element = document.querySelector(action.selector);
  if (!element)
    throw new Error(`Preview action target not found: ${action.selector}`);
  if (action.type === "click") {
    if (!(element instanceof HTMLElement))
      throw new Error("Click target must be an HTML element");
    if ((element as HTMLButtonElement).disabled)
      throw new Error("Preview action target is disabled");
    element.click();
  } else {
    if (
      !(
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
      )
    )
      throw new Error("Input target must be an input, select or textarea");
    if (element.disabled) throw new Error("Preview action target is disabled");
    const prototype =
      element instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : element instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      action.value ?? "",
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }
}
