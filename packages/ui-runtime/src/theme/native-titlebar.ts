import type { TitlebarBackdrop } from "./native-titlebar-backdrops";

/** Resolve CSS theme colors to opaque sRGB values accepted by native window controls. */
export function nativeTitlebarColors(
  page: string,
  ink: string,
  backdrops: readonly TitlebarBackdrop[] = [],
) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) return { color: page, symbolColor: ink };
  const probe = document.createElement("span");
  probe.hidden = true;
  document.documentElement.append(probe);
  const paint = (value: string) => {
    probe.style.color = value;
    context.fillStyle = getComputedStyle(probe).color;
    context.fillRect(0, 0, 1, 1);
    return `#${Array.from(context.getImageData(0, 0, 1, 1).data)
      .slice(0, 3)
      .map((channel) => channel.toString(16).padStart(2, "0"))
      .join("")}`;
  };
  try {
    paint(page);
    const color = paint(`var(--yomni-chrome-under, ${page})`);
    const symbolColor = paint(`var(--yomni-chrome-muted, ${ink})`);
    const dim = (base: string) => {
      paint(base);
      let result = base;
      for (const backdrop of backdrops) {
        context.globalAlpha = backdrop.opacity;
        result = paint(backdrop.color);
      }
      context.globalAlpha = 1;
      return result;
    };
    return { color: dim(color), symbolColor: dim(symbolColor) };
  } finally {
    probe.remove();
  }
}
