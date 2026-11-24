export interface ActionBarPlacementItem {
  id: string;
  size: number;
  priority: number;
}

/** Choose complete actions in priority order while keeping their visual order. */
export function placeActionBarItems(
  items: readonly ActionBarPlacementItem[],
  size: number,
  gap: number,
  moreSize: number,
  alwaysShowMore: boolean,
): ReadonlySet<string> {
  const total = items.reduce((sum, item) => sum + item.size, 0);
  if (!alwaysShowMore && total + gap * Math.max(0, items.length - 1) <= size) {
    return new Set(items.map((item) => item.id));
  }

  const sorted = [...items].sort((a, b) => b.priority - a.priority);
  const visible = new Set<string>();
  let remaining = size - moreSize;
  for (const item of sorted) {
    const required = item.size + gap;
    if (required <= remaining) {
      visible.add(item.id);
      remaining -= required;
    }
  }
  return visible;
}
