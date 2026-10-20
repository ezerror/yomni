import { expect, it } from "vitest";
import {
  parseFileReference,
  fileLocationSuffix,
} from "../../../modera-ui/src/file-location";
import { InlineFileCode } from "../apps/desktop/src/renderer/src/features/chat/InlineFileCode";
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
  expect(parseFileReference("D:/moderas/AGENTS.md:150")).toEqual({
    path: "D:/moderas/AGENTS.md",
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
