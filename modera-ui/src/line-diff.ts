export interface DiffRow {
  left?: { line: number; text: string; changed: boolean };
  right?: { line: number; text: string; changed: boolean };
}
/** Bounded line LCS: at most 201×201 cells; never quadratic in unbounded file size. */
export function lineDiff(before: string, after: string, start = 1) {
  const split = (text: string) =>
    text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
  const original = split(before),
    next = split(after);
  const a = original.slice(0, 200),
    b = next.slice(0, 200);
  const matrix = Array.from(
    { length: a.length + 1 },
    () => new Uint16Array(b.length + 1),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      matrix[i]![j] =
        a[i] === b[j]
          ? matrix[i + 1]![j + 1]! + 1
          : Math.max(matrix[i + 1]![j]!, matrix[i]![j + 1]!);
  const rows: DiffRow[] = [];
  let i = 0,
    j = 0,
    added = 0,
    removed = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      rows.push({
        left: { line: start + i, text: a[i++]!, changed: false },
        right: { line: start + j, text: b[j++]!, changed: false },
      });
      continue;
    }
    const left: NonNullable<DiffRow["left"]>[] = [],
      right: NonNullable<DiffRow["right"]>[] = [];
    while (
      (i < a.length || j < b.length) &&
      !(i < a.length && j < b.length && a[i] === b[j])
    ) {
      if (
        j >= b.length ||
        (i < a.length && matrix[i + 1]![j]! >= matrix[i]![j + 1]!)
      ) {
        left.push({ line: start + i, text: a[i++]!, changed: true });
        removed++;
      } else {
        right.push({ line: start + j, text: b[j++]!, changed: true });
        added++;
      }
    }
    for (let k = 0; k < Math.max(left.length, right.length); k++)
      rows.push({
        ...(left[k] ? { left: left[k]! } : {}),
        ...(right[k] ? { right: right[k]! } : {}),
      });
  }
  return {
    rows,
    added,
    removed,
    truncated: original.length > 200 || next.length > 200,
    newlineChanged:
      Boolean(before && after) &&
      (before.endsWith("\n") !== after.endsWith("\n") ||
        before.includes("\r\n") !== after.includes("\r\n")),
  };
}
