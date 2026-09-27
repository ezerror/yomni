import type { PluginSurfaceBounds } from "@modera/contracts";

const colorNames = [
  "page",
  "card",
  "control",
  "ink",
  "muted",
  "line",
  "soft",
] as const;
const colorProbes = new WeakMap<HTMLElement, HTMLElement[]>();

function probesFor(element: HTMLElement): HTMLElement[] {
  let probes = colorProbes.get(element);
  if (!probes) {
    probes = colorNames.map((name) => {
      const probe = document.createElement("span");
      probe.style.cssText = `position:fixed;visibility:hidden;pointer-events:none;color:var(--mu-${name})`;
      element.append(probe);
      return probe;
    });
    colorProbes.set(element, probes);
  }
  return probes;
}

export function frontendBounds(element: HTMLElement, cachedColors?: PluginSurfaceBounds["colors"]): PluginSurfaceBounds {
  const rect = element.getBoundingClientRect();
  const x = Math.ceil(rect.x),
    y = Math.ceil(rect.y),
    width = Math.floor(rect.width),
    height = Math.floor(rect.height);
  let visible =
    width > 0 &&
    height > 0 &&
    x >= 0 &&
    y >= 0 &&
    x + width <= innerWidth &&
    y + height <= innerHeight;
  // 原生视图在 DOM 之上：任何遮挡、滚动裁切都应隐藏它，而不是覆盖主体控件。
  for (
    let parent = element.parentElement;
    visible && parent;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent);
    const bounds = parent.getBoundingClientRect();
    if (
      /(auto|scroll|hidden|clip)/.test(style.overflowY) &&
      (rect.top < bounds.top || rect.bottom > bounds.bottom)
    )
      visible = false;
    if (
      /(auto|scroll|hidden|clip)/.test(style.overflowX) &&
      (rect.left < bounds.left || rect.right > bounds.right)
    )
      visible = false;
  }
  const intersects = (other: DOMRect) =>
    other.width > 0 &&
    other.height > 0 &&
    rect.left < other.right &&
    rect.right > other.left &&
    rect.top < other.bottom &&
    rect.bottom > other.top;
  if (visible) for (const overlay of document.querySelectorAll(
    '[role="dialog"], [role="menu"], [aria-modal="true"]',
  )) {
    if (!overlay.contains(element) && intersects(overlay.getBoundingClientRect())) visible = false;
  }
  const points = [
    [x + 10, y + 10],
    [x + width - 10, y + height - 10],
    [x + width / 2, y + height / 2],
  ];
  visible &&= points.every(([px, py]) => {
    const top = document.elementFromPoint(px!, py!);
    return top === element || !!(top && element.contains(top));
  });
  const style = getComputedStyle(element);
  const colors = cachedColors ?? (() => {
    const probes = probesFor(element);
    return Object.fromEntries(colorNames.map((name, index) => [
      name,
      getComputedStyle(probes[index]!).color || style.getPropertyValue(`--mu-${name}`).trim(),
    ])) as PluginSurfaceBounds["colors"];
  })();
  return {
    accent:
      style.getPropertyValue("--mu-accent").trim() ||
      style.getPropertyValue("--accent").trim() ||
      "#3977f6",
    colors,
    x: Math.max(0, x),
    y: Math.max(0, y),
    width: Math.max(0, width),
    height: Math.max(0, height),
    visible,
  };
}
