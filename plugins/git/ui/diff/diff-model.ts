import { parseDiffFromFile } from "@pierre/diffs";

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
  Map<boolean, ReturnType<typeof parseDiffFromFile>>
>();
let nextCacheKey = 0;
const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export function createReviewDiff(
  file: ReviewDiffFile,
  ignoreWhitespace: boolean,
) {
  const cached = cacheKeys.get(file)?.get(ignoreWhitespace);
  if (cached) return cached;
  const before = (file.before ?? "").replace(/\r\n?/g, "\n");
  const after = (file.after ?? "").replace(/\r\n?/g, "\n");
  // Compare spacing independently from the source shown to the user. jsdiff's
  // ignoreWhitespace option only ignores leading/trailing space, not interior space.
  const compare = (text: string) =>
    ignoreWhitespace ? text.replace(/[^\S\n]/g, "") : text;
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
  let variants = cacheKeys.get(file);
  if (!variants) cacheKeys.set(file, (variants = new Map()));
  variants.set(ignoreWhitespace, result);
  return result;
}
