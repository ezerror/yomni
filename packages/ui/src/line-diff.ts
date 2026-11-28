export interface DiffRow {
  left?: { line: number; text: string; changed: boolean };
  right?: { line: number; text: string; changed: boolean };
}

export const diffPageSize = 200;

/** Preserve the two line ranges reported by each unified diff hunk. */
export function unifiedLineDiff(patch: string, offset = 0, limit = diffPageSize) {
  const rows: DiffRow[] = [];
  const removedRows: NonNullable<DiffRow["left"]>[] = [];
  const addedRows: NonNullable<DiffRow["right"]>[] = [];
  const end = offset + limit;
  let left = 0, right = 0, leftRemaining = 0, rightRemaining = 0;
  let added = 0, removed = 0, rowCount = 0;
  let groupRemoved = 0, groupAdded = 0;
  function append(row: DiffRow) {
    if (rowCount >= offset && rowCount < end) rows.push(row);
    rowCount++;
  }
  function flush() {
    // Both sides start at the same aligned row. Buffer only cells on this page.
    for (let i = 0; i < Math.max(removedRows.length, addedRows.length); i++)
      rows.push({ left: removedRows[i], right: addedRows[i] });
    rowCount += Math.max(groupRemoved, groupAdded);
    removedRows.length = 0;
    addedRows.length = 0;
    groupRemoved = 0;
    groupAdded = 0;
  }
  for (const line of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      flush();
      left = Number(header[1]);
      leftRemaining = Number(header[2] ?? 1);
      right = Number(header[3]);
      rightRemaining = Number(header[4] ?? 1);
      continue;
    }
    const value = line.slice(1);
    if (line.startsWith("-") && leftRemaining > 0) {
      removed++;
      leftRemaining--;
      const index = rowCount + groupRemoved++;
      if (index >= offset && index < end) removedRows.push({ line: left, text: value, changed: true });
      left++;
    } else if (line.startsWith("+") && rightRemaining > 0) {
      added++;
      rightRemaining--;
      const index = rowCount + groupAdded++;
      if (index >= offset && index < end) addedRows.push({ line: right, text: value, changed: true });
      right++;
    } else if (line.startsWith(" ") && leftRemaining > 0 && rightRemaining > 0) {
      flush();
      leftRemaining--;
      rightRemaining--;
      append({
        left: { line: left++, text: value, changed: false },
        right: { line: right++, text: value, changed: false },
      });
    }
  }
  flush();
  return { rows, added, removed, rowCount, truncated: rowCount > diffPageSize, newlineChanged: false };
}
/** Bounded line LCS: at most 201×201 cells; never quadratic in unbounded file size. */
export function lineDiff(before: string, after: string, start = 1, offset = 0, limit = diffPageSize) {
  const split = (text: string) =>
    text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
  const original = split(before),
    next = split(after);
  if (!original.length || !next.length) {
    const lines = original.length ? original : next;
    const side = original.length ? "left" : "right";
    const rows: DiffRow[] = lines.slice(offset, offset + limit).map((text, index) => ({
      [side]: { line: start + offset + index, text, changed: true },
    }));
    return {
      rows,
      rowCount: lines.length,
      added: next.length,
      removed: original.length,
      truncated: lines.length > diffPageSize,
      newlineChanged: false,
    };
  }
  const a = original.slice(0, diffPageSize),
    b = next.slice(0, diffPageSize);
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
    rowCount: rows.length,
    added,
    removed,
    truncated: original.length > diffPageSize || next.length > diffPageSize,
    newlineChanged:
      Boolean(before && after) &&
      (before.endsWith("\n") !== after.endsWith("\n") ||
        before.includes("\r\n") !== after.includes("\r\n")),
  };
}
