import { expect, it } from "vitest";
import { parseGitChangeList } from "../src/git-change-list";

// ORCA: src/shared/git/diff/git-change-list.test.ts.
const fields = (...values: string[]) => values.join("\0") + "\0";
const unusual = ':(literal)日本語\tnew\n"file" => name';
const former = 'older\tfile\n"quoted"';

it("ORCA Git change list keeps literal filenames and rename/copy pairs in name-status output", () => {
  const input = fields(
    "M",
    unusual,
    "R100",
    former,
    "renamed",
    "C85",
    "source",
    "copy",
    "T",
    "type",
  );
  expect(parseGitChangeList(input, "name-status")).toEqual([
    { path: unusual, status: "modified" },
    { path: "renamed", oldPath: former, status: "renamed" },
    { path: "copy", oldPath: "source", status: "copied" },
    { path: "type", status: "modified" },
  ]);
  expect(parseGitChangeList("", "name-status")).toEqual([]);
  expect(() =>
    parseGitChangeList(fields("R100", former), "name-status"),
  ).toThrow("Incomplete");
  expect(() =>
    parseGitChangeList(fields("invalid", "file"), "name-status"),
  ).toThrow("Invalid");
  expect(() => parseGitChangeList(fields("M", ""), "name-status")).toThrow(
    "Missing",
  );
});

it("ORCA Git change list associates raw statistics without breaking path delimiters", () => {
  const input = fields(
    ":100644 100644 abc def M",
    unusual,
    ":100644 100644 abc abc R100",
    former,
    "renamed",
    `3\t2\t${unusual}`,
    "0\t0\t",
    former,
    "renamed",
  );
  expect(parseGitChangeList(input)).toEqual([
    { path: unusual, status: "modified", added: 3, removed: 2 },
    {
      path: "renamed",
      oldPath: former,
      status: "renamed",
      added: 0,
      removed: 0,
    },
  ]);
});

it("ORCA Git change list rejects malformed or truncated raw records", () => {
  expect(parseGitChangeList("")).toEqual([]);
  expect(() =>
    parseGitChangeList(`${fields(":100644 100644 a b M")}filename`),
  ).toThrow("Incomplete");
  expect(() =>
    parseGitChangeList(fields(":100644 100644 a a R100", "old")),
  ).toThrow("Incomplete");
  expect(() => parseGitChangeList(fields(":invalid", "name"))).toThrow(
    "Invalid",
  );
});
