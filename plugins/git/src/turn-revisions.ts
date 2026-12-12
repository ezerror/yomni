import { git } from "./git-backend";

// A selector with the entry time stays stable as later HEAD movements are added.
const logFormat = [
  "-c", "log.showSignature=false", "log", "-g", "--date=raw", "--format=%H%x09%gD%x09%gs",
];

export async function turnReflogCursor(root: string, signal: AbortSignal) {
  return (await git(root, [...logFormat, "-1", "HEAD"], signal)).trimEnd();
}

export async function turnRevisionBases(
  root: string, startHead: string, endHead: string, cursor: string, signal: AbortSignal,
): Promise<Map<string, string> | undefined> {
  const log = await git(root, [...logFormat, "-257", "HEAD"], signal);
  const entries = log.trimEnd().split("\n");
  const boundary = entries.indexOf(cursor);
  if (boundary < 1 || !cursor.startsWith(startHead + "\t") || !entries[0]?.startsWith(endHead + "\t"))
    return undefined;

  const bases = new Map<string, string>();
  for (let index = boundary - 1; index >= 0; index--) {
    const [commit = "", , action = ""] = entries[index]!.split("\t");
    const previous = entries[index + 1]!.split("\t")[0]!;
    // Checkout, reset, fast-forward and automatic rebase replay bring in
    // existing content. A merge can additionally contain a local resolution.
    const merge = /^(?:(?:merge |pull\b).*: Merge made by|commit \(merge\):)/.test(action);
    const local = /^(?:commit(?: \((?:initial|amend)\))?|cherry-pick|revert|rebase \(continue\)):/i.test(action);
    if (!merge && !local)
      continue;
    const args = merge
      ? ["show", "--remerge-diff", "--format=", "--no-notes", "--no-renames", "--name-only", "-z", commit, "--"]
      : ["diff", "--no-renames", "--name-only", "-z", previous, commit, "--"];
    for (const path of (await git(root, args, signal)).split("\0"))
      if (path && !bases.has(path)) bases.set(path, previous);
  }
  return bases;
}
