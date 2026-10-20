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

it("keeps branch names as code while allowing explicit directory references", () => {
  for (const branch of [
    "fix/ui-polish",
    "feature/chat-layout",
    "origin/main",
    "release/v1.2",
  ]) {
    expect(inlineFilePath(branch)).toBeUndefined();
  }
  expect(inlineFilePath("src/components")).toBeUndefined();
  expect(inlineFilePath("./src/components")).toBe("./src/components");
  expect(inlineFilePath("src/components", true)).toBe("./src/components");
  expect(inlineFilePath("src/chat/view.tsx")).toBe("./src/chat/view.tsx");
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
