/** Relative close actions apply only to the tab order of one pane. */
export function keysToClose(
  keys: readonly string[],
  target: string,
  side: "left" | "right",
): Set<string> {
  const index = keys.indexOf(target);
  if (index < 0) return new Set();
  return new Set(
    side === "left" ? keys.slice(0, index) : keys.slice(index + 1),
  );
}
