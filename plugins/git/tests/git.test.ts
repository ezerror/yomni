import { expect, test } from "vitest";
import { selectedPaths } from "../src/git-backend";
test("rejects traversal and Git metadata while preserving literal filenames", () => {
  for (const path of [
    "../outside",
    ".git/config",
    "C:/outside",
    "/outside",
    "a/../b",
    "a/\u0000b",
  ])
    expect(() => selectedPaths([path], true)).toThrow();
  expect(selectedPaths(["a [1].txt", "--name.txt"], true)).toEqual([
    "a [1].txt",
    "--name.txt",
  ]);
  expect(() => selectedPaths([], true)).toThrow();
});
