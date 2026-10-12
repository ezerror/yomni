/** Snap only after dragging past the normal width limits. */
export function rightRegionDragAction(requested: number, width: number) {
  if (requested <= Math.min(100, width * 0.15)) return "hide";
  if (requested >= width - Math.min(100, width * 0.15)) return "expand";
  return "resize";
}
