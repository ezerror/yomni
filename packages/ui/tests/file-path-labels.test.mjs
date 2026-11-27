import { test } from "node:test";
import assert from "node:assert/strict";
import { filePathLabels } from "../src/file-path-labels.ts";

test("only matching file names need the shortest distinct parent suffix", () => {
  const paths = [
    "alpha/docs/guide.txt",
    "beta\\docs\\guide.txt",
    "gamma/notes/guide.txt",
    "alpha/docs/checklist.txt",
  ];
  const labels = filePathLabels(paths);
  assert.deepEqual([...labels.values()], [
    { name: "guide.txt", directory: "alpha/docs" },
    { name: "guide.txt", directory: "beta/docs" },
    { name: "guide.txt", directory: "notes" },
    { name: "checklist.txt" },
  ]);
  assert.deepEqual(filePathLabels([paths[0]]).get(paths[0]), { name: "guide.txt" });
});

test("distinguishes relative roots, absolute roots and nested directories", () => {
  const paths = ["index.txt", "/index.txt", "docs/index.txt", "/docs/index.txt", "C:\\index.txt"];
  assert.deepEqual(
    [...filePathLabels(paths).values()].map(({ directory }) => directory),
    [".", "/", "docs", "/docs", "C:"],
  );
});
