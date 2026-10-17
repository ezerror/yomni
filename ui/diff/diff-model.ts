import { parseDiffFromFile } from "@pierre/diffs";

export interface ReviewDiffFile {
  path: string;
  status: string;
  before?: string;
  after?: string;
  unavailable?: string;
}
const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export function createReviewDiff(
  file: ReviewDiffFile,
  ignoreWhitespace: boolean,
) {
  const before = (file.before ?? "").replace(/\r\n?/g, "\n");
  const after = (file.after ?? "").replace(/\r\n?/g, "\n");
  // Compare spacing independently from the source shown to the user. jsdiff's
  // ignoreWhitespace option only ignores leading/trailing space, not interior space.
  const compare = (text: string) =>
    ignoreWhitespace ? text.replace(/[^\S\n]/g, "") : text;
  const metadata = parseDiffFromFile(
    file.status === "added"
      ? null
      : { name: file.path, contents: compare(before) },
    file.status === "deleted"
      ? null
      : { name: file.path, contents: compare(after) },
  );
  return {
    ...metadata,
    deletionLines: lines(before),
    additionLines: lines(after),
  };
}
