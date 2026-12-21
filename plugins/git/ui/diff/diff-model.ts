import { createTwoFilesPatch } from "diff";
import { parseDiffFromFile, processFile } from "@pierre/diffs";

export interface ReviewDiffFile {
  path: string;
  oldPath?: string;
  status: string;
  before?: string;
  after?: string;
  unavailable?: string;
}
// Content identity, not path alone: edits cannot reuse stale highlighting.
const cacheKeys = new WeakMap<
  ReviewDiffFile,
  Map<boolean | "folded", ReturnType<typeof parseDiffFromFile>>
>();
let nextCacheKey = 0;
const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export function createReviewDiff(
  file: ReviewDiffFile,
  ignoreWhitespace: boolean,
  folded = false,
) {
  const key = folded && !ignoreWhitespace && file.status === "modified" &&
    file.before && file.after ? "folded" : ignoreWhitespace;
  let variants = cacheKeys.get(file);
  const cached = variants?.get(key);
  if (cached) return cached;
  if (!variants) cacheKeys.set(file, (variants = new Map()));
  const before = (file.before ?? "").replace(/\r\n?/g, "\n");
  const after = (file.after ?? "").replace(/\r\n?/g, "\n");
  // Compare spacing independently from the source shown to the user. jsdiff's
  // ignoreWhitespace option only ignores leading/trailing space, not interior space.
  const compare = (text: string) =>
    ignoreWhitespace ? text.replace(/[^\S\n]/g, "") : text;
  // A simple separator cannot expand an individual gap. Send only the
  // hunks to Shiki until the user asks for the full file. The parser keeps
  // the original line numbers but indexes tokens within the patch.
  if (key === "folded") {
    const patch = createTwoFilesPatch(file.oldPath ?? file.path, file.path, before, after);
    const partial = processFile(patch);
    // The full renderer automatically reveals a single unchanged line,
    // including a trailing line with no final newline.
    const last = partial?.hunks.at(-1);
    if (partial && last && !partial.hunks.some(hunk => hunk.collapsedBefore === 1) &&
        lines(after).length !== last.additionStart + last.additionCount) {
      const result = { ...partial, cacheKey: `review:${++nextCacheKey}` };
      variants.set(key, result);
      return result;
    }
  }
  const metadata = parseDiffFromFile(
    file.status === "added"
      ? null
      : { name: file.oldPath ?? file.path, contents: compare(before) },
    file.status === "deleted"
      ? null
      : { name: file.path, contents: compare(after) },
  );
  const result = {
    ...metadata,
    cacheKey: `review:${++nextCacheKey}`,
    deletionLines: lines(before),
    additionLines: lines(after),
  };
  variants.set(key, result);
  return result;
}
