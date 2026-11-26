import { expect, it } from "vitest";
import {
  parseFileReference,
  fileLocationSuffix,
} from "../../../packages/ui/src/file-location";
import { InlineFileCode } from "../ui/features/chat/InlineFileCode";
it("keeps branch names and expressions as ordinary code", () => {
  for (const text of [
    "fix/ui-polish",
    "release/v1.2",
    "origin/main",
    "value.length",
    "src/app.ts",
  ]) {
    const element = InlineFileCode({ children: text });
    expect(element.type).toBe("code");
    expect(element.props.children).toBe(text);
  }
});
it("separates named link targets from positions", () => {
  expect(parseFileReference("D:/yomni/AGENTS.md:150")).toEqual({
    path: "D:/yomni/AGENTS.md",
    line: 150,
  });
  expect(parseFileReference("src/app.ts#L12C3-L15C8")).toEqual({
    path: "./src/app.ts",
    line: 12,
    column: 3,
    endLine: 15,
    endColumn: 8,
  });
  expect(parseFileReference("file:///D:/My%20Project/app.ts:9")).toEqual({
    path: "D:/My Project/app.ts",
    line: 9,
  });
  expect(fileLocationSuffix({ line: 150 })).toBe(" (line 150)");
  expect(parseFileReference("https://example.com/a.ts:12")).toBeUndefined();
  expect(parseFileReference("app.ts:0")).toBeUndefined();
  expect(parseFileReference("app.ts:10-2")).toBeUndefined();
});

it("opens Windows drive links written as URL pathnames", () => {
  expect(parseFileReference("/D:/pals/todo/keyboard.txt")).toEqual({
    path: "D:/pals/todo/keyboard.txt",
  });
  expect(parseFileReference("/d:/My%20Project/app.ts#L12C3-L15C8")).toEqual({
    path: "d:/My Project/app.ts",
    line: 12,
    column: 3,
    endLine: 15,
    endColumn: 8,
  });
  expect(parseFileReference("/home/user/app.ts")).toEqual({
    path: "/home/user/app.ts",
  });
  expect(parseFileReference("file://server/share/app.ts")).toEqual({
    path: "//server/share/app.ts",
  });
});
