import { expect, it } from "vitest";
import {
  quickOpenFileLabel,
  quickOpenFileQuery,
} from "../ui/app/quick-open-file-query";

const sshRoot = "ssh://profile/home/qa/project";

it("targets the same remote file when pasting raw paths, encoded links or a file URI", () => {
  const name = "Todo #qa 例子.txt";
  const absolutePath = "/home/qa/project/src/" + name;
  const encoded = "/home/qa/project/src/" + encodeURIComponent(name);
  for (const query of [
    absolutePath + ":2:4",
    encoded + "#L2C4",
    "file://" + encoded + "#L2C4",
  ]) {
    expect(quickOpenFileQuery(query, sshRoot)).toEqual({
      exact: "ssh://profile" + encoded,
      needle: name,
      directory: "src",
      location: { path: absolutePath, line: 2, column: 4 },
    });
  }
  expect(quickOpenFileQuery("file://" + encoded, sshRoot).needle).toBe(name);
  expect(quickOpenFileLabel("ssh://profile" + encoded)).toBe(absolutePath);
});

it("keeps prefix search relative and preserves literal names without a position", () => {
  expect(quickOpenFileQuery("src/mod", sshRoot).needle).toBe("src/mod");
  expect(quickOpenFileQuery(" file%20name.txt ", sshRoot).needle).toBe(
    "file%20name.txt",
  );
  expect(quickOpenFileQuery("Todo #qa 例子.txt:2", sshRoot)).toEqual({
    needle: "Todo #qa 例子.txt",
    location: { path: "./Todo #qa 例子.txt", line: 2 },
  });
});

it("scopes drive paths to their current workspace and excludes siblings", () => {
  expect(
    quickOpenFileQuery("file:///D:/Repo/Src/Thing.ts:3", "d:\\repo"),
  ).toMatchObject({
    exact: "d:/repo/src/thing.ts",
    needle: "thing.ts",
    directory: "src",
    location: { line: 3 },
  });
  expect(
    quickOpenFileQuery("/home/qa/project-else/src/same.txt", sshRoot),
  ).toMatchObject({
    outside: true,
    needle: "",
  });
  expect(quickOpenFileQuery("D:/repo/src/same.txt", sshRoot)).toMatchObject({
    outside: true,
    needle: "",
  });
});
