export interface DiffRow {
  left?: { line: number; text: string; changed: boolean };
  right?: { line: number; text: string; changed: boolean };
}

/** Preserve the two line ranges reported by each unified diff hunk. */
export function unifiedLineDiff(patch: string) {
  const rows: DiffRow[] = [];
  const removedRows: NonNullable<DiffRow["left"]>[] = [];
  const addedRows: NonNullable<DiffRow["right"]>[] = [];
  const limit = 200;
  let left = 0, right = 0, leftRemaining = 0, rightRemaining = 0;
  let added = 0, removed = 0, truncated = false;
  function append(row: DiffRow) {
    if (rows.length < limit) rows.push(row);
    else truncated = true;
  }
  function flush() {
    for (let i = 0; i < Math.max(removedRows.length, addedRows.length); i++)
      append({ left: removedRows[i], right: addedRows[i] });
    removedRows.length = 0;
    addedRows.length = 0;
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
      if (removedRows.length < limit)
        removedRows.push({ line: left, text: value, changed: true });
      else truncated = true;
      left++;
    } else if (line.startsWith("+") && rightRemaining > 0) {
      added++;
      rightRemaining--;
      if (addedRows.length < limit)
        addedRows.push({ line: right, text: value, changed: true });
      else truncated = true;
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
  return { rows, added, removed, truncated, newlineChanged: false };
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
    added: original.length === 0 ? next.length : added,
    removed: next.length === 0 ? original.length : removed,
    truncated: original.length > 200 || next.length > 200,
    newlineChanged:
      Boolean(before && after) &&
      (before.endsWith("\n") !== after.endsWith("\n") ||
        before.includes("\r\n") !== after.includes("\r\n")),
  };
}
