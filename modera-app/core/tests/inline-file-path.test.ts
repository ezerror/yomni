import { expect, it } from "vitest";
import { inlineFilePath } from "../apps/desktop/src/renderer/src/features/chat/inline-file-path";

it("routes absolute and project-relative paths without changing their displayed text", () => {
  expect(inlineFilePath("C:\\My Images\\image.png")).toBe(
    "C:\\My Images\\image.png",
  );
  expect(inlineFilePath("/tmp/image.png")).toBe("/tmp/image.png");
  expect(inlineFilePath("assets/image.png")).toBe("./assets/image.png");
  expect(inlineFilePath("../image.png")).toBe("./../image.png");
  expect(inlineFilePath("image.png")).toBe("./image.png");
});

it("leaves commands, URLs, expressions and fenced code as code", () => {
  for (const text of [
    "npm run build",
    "https://example.com/a.png",
    "//example.com/a.png",
    "foo()",
    "a / b",
    "assets/image.png\n",
    "const x = 1",
    "value",
    "value.length",
  ]) {
    expect(inlineFilePath(text)).toBeUndefined();
  }
});
