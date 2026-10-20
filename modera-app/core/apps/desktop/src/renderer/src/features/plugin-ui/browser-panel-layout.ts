type Bounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
};

/** Round inward and clip cached page geometry after a panel resize or tab switch. */
export function browserPanelLayout(
  bounds: Bounds,
  rect: { x: number; y: number; width: number; height: number },
) {
  const x = Math.ceil(rect.x);
  const y = Math.ceil(rect.y);
  const width = Math.max(0, Math.floor(rect.x + rect.width) - x);
  const height = Math.max(0, Math.floor(rect.y + rect.height) - y);
  const left = Math.min(width, Math.max(0, Math.ceil(bounds.x)));
  const top = Math.min(height, Math.max(0, Math.ceil(bounds.y)));
  const right = Math.min(width, Math.floor(bounds.x + bounds.width));
  const bottom = Math.min(height, Math.floor(bounds.y + bounds.height));
  const pageWidth = Math.max(0, right - left);
  const pageHeight = Math.max(0, bottom - top);
  const visible = bounds.visible && pageWidth > 0 && pageHeight > 0;
  return {
    frame: { x, y, width, height, visible },
    bounds: {
      x: x + left,
      y: y + top,
      width: pageWidth,
      height: pageHeight,
      visible,
    },
  };
}
