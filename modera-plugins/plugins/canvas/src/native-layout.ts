export interface NativeLayoutPosition { x: number; y: number }
export interface NativeLayoutBox extends NativeLayoutPosition { width: number; height: number }

export const nativeLayoutSize = (kind: "turn" | "material" | "draft", attachments = 0) => kind === "draft"
  ? { width: 480, height: 360 }
  : kind === "material" ? { width: 300, height: 170 }
    : { width: attachments ? 780 : 380, height: Math.max(420, attachments * 190) };

/** Only automatic placements use this; explicit drag/drop positions remain authoritative. */
export function freeNativePosition(position: NativeLayoutPosition, size: { width: number; height: number }, occupied: readonly NativeLayoutBox[]): NativeLayoutPosition {
  const next = { ...position };
  for (let attempt = 0; attempt <= occupied.length; attempt++) {
    const collisions = occupied.filter(box => next.x < box.x + box.width + 20 && next.x + size.width + 20 > box.x && next.y < box.y + box.height + 20 && next.y + size.height + 20 > box.y);
    if (!collisions.length) return next;
    next.y = collisions.reduce((bottom, box) => Math.max(bottom, box.y + box.height + 20), next.y);
  }
  throw new Error("Canvas has no available automatic node position");
}
