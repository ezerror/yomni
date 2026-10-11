export const DEFAULT_DETAIL_WIDTH = 480;
export const MIN_DETAIL_WIDTH = 360;
export const DETAIL_NARROW_WIDTH = 760;

export function detailWidthKey(
  projectId: string,
  contributionId: string,
): string {
  return `modera.workbench.detail-width.v1:${[projectId, contributionId].map(encodeURIComponent).join(":")}`;
}

export function readDetailWidth(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 12) return DEFAULT_DETAIL_WIDTH;
    const value = Number(raw);
    return Number.isFinite(value) && value >= MIN_DETAIL_WIDTH && value <= 1600
      ? value
      : DEFAULT_DETAIL_WIDTH;
  } catch {
    return DEFAULT_DETAIL_WIDTH;
  }
}

export function detailBounds(containerWidth: number) {
  const width = Number.isFinite(containerWidth)
    ? Math.max(0, containerWidth)
    : 0;
  const narrow = width <= DETAIL_NARROW_WIDTH;
  const maximum = narrow
    ? Math.max(0, width - 24)
    : Math.max(MIN_DETAIL_WIDTH, Math.min(1600, width * 0.7, width - 356));
  return { narrow, minimum: narrow ? maximum : MIN_DETAIL_WIDTH, maximum };
}

export function clampDetailWidth(
  width: number,
  containerWidth: number,
): number {
  const bounds = detailBounds(containerWidth);
  return Math.min(
    bounds.maximum,
    Math.max(
      bounds.minimum,
      Number.isFinite(width) ? width : DEFAULT_DETAIL_WIDTH,
    ),
  );
}

export function saveDetailWidth(key: string, width: number): void {
  if (!Number.isFinite(width) || width < MIN_DETAIL_WIDTH || width > 1600)
    throw new Error("Invalid detail width");
  localStorage.setItem(key, String(Math.round(width)));
}
