import { test } from "node:test";
import assert from "node:assert/strict";
import { createReviewDiff, createReviewDiffCache } from "../ui/diff/diff-model.ts";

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

test("folded reviews tokenize just the hunks and preserve original positions on expansion", () => {
  const before = Array.from({ length: 3300 }, (_, i) => "line " + i).join("\r\n");
  const file = {
    path: "example.ts",
    status: "modified",
    before,
    after: before.replace("line 1250", "change").replace("line 2100", "new\nline"),
  };
  const folded = createReviewDiff(file, false, true);
  const full = createReviewDiff(file, false);
  assert.equal(folded.isPartial, true);
  assert.equal(full.isPartial, false);
  assert.ok(folded.additionLines.length < 30);
  assert.equal(full.deletionLines.length, 3300);
  assert.notEqual(full.cacheKey, folded.cacheKey);
  assert.equal(createReviewDiff(file, false, true), folded);
  assert.equal(folded.hunks.length, 2);
  for (const hunk of folded.hunks) {
    for (const side of ["addition", "deletion"]) {
      const count = hunk[side + "Count"];
      const index = hunk[side + "LineIndex"];
      const start = hunk[side + "Start"] - 1;
      assert.deepEqual(folded[side + "Lines"].slice(index, index + count),
        full[side + "Lines"].slice(start, start + count));
    }
  }
});

test("folding preserves one-line gaps, whitespace mode and whole-file changes", () => {
  const before = Array.from({ length: 30 }, (_, i) => "value " + i).join("\n");
  for (const n of [5, 24]) {
    const file = { path: "f.ts", status: "modified", before, after: before.replace("value " + n, "other") };
    assert.equal(createReviewDiff(file, false, true).isPartial, false);
  }
  const file = { path: "f.ts", status: "modified", before, after: before.replace("value 12", "new") };
  assert.equal(createReviewDiff(file, true, true), createReviewDiff(file, true));
  assert.equal(createReviewDiff({ ...file, status: "added", before: "" }, false, true).type, "new");
});

test("project diff metadata requires matching content and options and is released on eviction", () => {
  const cache = createReviewDiffCache();
  const file = { path: "a.js", status: "modified", before: "old", after: "new" };
  const read = (patch = {}, spaces = false) => cache.value({ ...file, ...patch }, spaces, false);
  const first = read();
  assert.equal(read(), first);
  assert.notEqual(read({}, true), first);
  const changed = read({ after: "revised" });
  assert.notEqual(changed, first);
  assert.deepEqual(changed.additionLines, ["revised"]);
  const second = read();
  for (let i = 0; i < 16; i++) read({ path: i + ".js" });
  const reopened = read();
  assert.notEqual(reopened, second);
  cache.dispose();
  assert.notEqual(read(), reopened);
});
