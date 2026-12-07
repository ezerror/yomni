type ChangeStatus = "added" | "deleted" | "modified" | "renamed" | "copied";

interface ChangeEntry {
  path: string;
  status: ChangeStatus;
  oldPath?: string;
  added?: number;
  removed?: number;
  binary?: true;
}

const statuses: Partial<Record<string, ChangeStatus>> = {
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
};

/** Git emits raw records followed by numstat records, both with NUL-delimited paths. */
export function parseGitChangeList(
  output: string,
  format: "raw" | "name-status" = "raw",
): ChangeEntry[] {
  let offset = 0;
  function field() {
    const end = output.indexOf("\0", offset);
    if (end < 0) throw new Error("Incomplete Git change record");
    const value = output.slice(offset, end);
    offset = end + 1;
    return value;
  }
  function pathField() {
    const path = field();
    if (!path) throw new Error("Missing Git change path");
    return path;
  }

  const entries: ChangeEntry[] = [];
  while (
    offset < output.length &&
    (format === "name-status" || output[offset] === ":")
  ) {
    const header = field();
    const match = (
      format === "raw"
        ? /^:[0-7]{6} [0-7]{6} [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/
        : /^([A-Z])\d*$/
    ).exec(header);
    if (!match) throw new Error("Invalid Git change record");
    const status = statuses[match[1]!] ?? "modified";
    const firstPath = pathField();
    entries.push(
      status === "renamed" || status === "copied"
        ? { path: pathField(), oldPath: firstPath, status }
        : { path: firstPath, status },
    );
  }

  const stats = new Map<
    string,
    Pick<ChangeEntry, "added" | "removed" | "binary">
  >();
  while (offset < output.length) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(field());
    if (!match) throw new Error("Invalid Git change statistics");
    const [, added, removed, inlinePath] = match;
    let path = inlinePath;
    if (!path) {
      pathField(); // Rename and copy records carry the original and destination separately.
      path = pathField();
    }
    stats.set(
      path,
      added === "-" || removed === "-"
        ? { binary: true }
        : { added: Number(added), removed: Number(removed) },
    );
  }
  for (const entry of entries) Object.assign(entry, stats.get(entry.path));
  return entries;
}
