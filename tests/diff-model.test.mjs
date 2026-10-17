import { test } from "node:test";
import assert from "node:assert/strict";
import { createReviewDiff } from "../ui/diff/diff-model.ts";

test("ignoring spacing keeps original text and meaningful before/after hunks", () => {
  const file = {
    path: "a.js",
    status: "modified",
    before: "  const value = 1;\r\nkeep();\r\n",
    after: "const  value = 1;\r\nnext();\r\n",
  };
  const model = createReviewDiff(file, true);
  assert.deepEqual(model.deletionLines, ["  const value = 1;\n", "keep();\n"]);
  assert.deepEqual(model.additionLines, ["const  value = 1;\n", "next();\n"]);
  assert.equal(
    model.hunks.reduce((sum, hunk) => sum + hunk.additionLines, 0),
    1,
  );
});
test("spacing-only changes disappear without modifying displayed source", () => {
  const file = {
    path: "a.js",
    status: "modified",
    before: "const value = 1;\n",
    after: "const  value = 1;\n",
  };
  assert.equal(createReviewDiff(file, false).hunks.length, 1);
  const model = createReviewDiff(file, true);
  assert.equal(model.hunks.length, 0);
  assert.deepEqual(model.additionLines, [file.after]);
});
test("whole-file additions and deletions retain all lines, including an empty final line", () => {
  for (const status of ["added", "deleted"]) {
    const model = createReviewDiff(
      {
        path: "a.txt",
        status,
        before: status === "deleted" ? "a\n\n" : "",
        after: status === "added" ? "a\n\n" : "",
      },
      false,
    );
    assert.equal(model.type, status === "added" ? "new" : "deleted");
    assert.deepEqual(
      status === "added" ? model.additionLines : model.deletionLines,
      ["a\n", "\n"],
    );
  }
});

test("immutable snapshots reuse parsed diffs and edits receive distinct highlight keys", () => {
  const file = { path: "a.js", status: "modified", before: "a", after: "b" };
  const first = createReviewDiff(file, false);
  assert.equal(createReviewDiff(file, false), first);
  assert.notEqual(createReviewDiff(file, true).cacheKey, first.cacheKey);
  assert.notEqual(
    createReviewDiff({ ...file, after: "c" }, false).cacheKey,
    first.cacheKey,
  );
});
