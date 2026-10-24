import { reviewTranslator } from "../src/i18n";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { RenderedPreview, supportsPreview } from "../ui/RenderedPreview";

describe("review rendered preview", () => {
  it("renders Markdown images and GFM without executable HTML or unsafe links", () => {
    const result = renderToStaticMarkup(
      createElement(RenderedPreview, {
        file: {
          path: "test.md",
          status: "added",
          after:
            "# Title\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n![remote](https://example.invalid/a.png)\n\n[unsafe](javascript:alert(1))",
        },
        split: false,
        t: reviewTranslator("zh-CN"),
        copyCode: async () => {},
      }),
    );
    expect(result).toContain("<h1>Title</h1>");
    expect(result).toContain("<table>");
    expect(result).not.toContain("<script>");
    expect(result).toContain('src="https://example.invalid/a.png"');
    expect(result).toContain('alt="remote"');
    expect(result).not.toContain('href="javascript:');
  });
  it("previews deleted Markdown from its before version", () => {
    const result = renderToStaticMarkup(
      createElement(RenderedPreview, {
        file: { path: "test.markdown", status: "deleted", before: "# Deleted" },
        split: false,
        t: reviewTranslator("zh-CN"),
        copyCode: async () => {},
      }),
    );
    expect(result).toContain("<h1>Deleted</h1>");
    expect(result).toContain("修改前预览");
  });
  it("isolates HTML before/after frames and only supports known preview types", () => {
    const result = renderToStaticMarkup(
      createElement(RenderedPreview, {
        file: {
          path: "test.html",
          status: "modified",
          before: "old",
          after: "new",
        },
        split: true,
        t: reviewTranslator("en"),
        copyCode: async () => {},
      }),
    );
    expect(result.match(/<iframe/g)).toHaveLength(2);
    expect(result).toContain('sandbox=""');
    expect(result).toContain("default-src &#x27;none&#x27;");
    expect(supportsPreview("README.MD")).toBe(true);
    expect(supportsPreview("test.js")).toBe(false);
  });
  it("shares math, syntax highlighting, and code/table presentation with chat", () => {
    const result = renderToStaticMarkup(
      createElement(RenderedPreview, {
        file: {
          path: "test.md",
          status: "added",
          after: "$$x^2$$\n\n```js\nconst answer = 42;\n```\n\n| A |\n| - |\n| B |",
        },
        split: false,
        t: reviewTranslator("en"),
        copyCode: async () => {},
      }),
    );
    expect(result).toContain("katex");
    expect(result).toContain("hljs-keyword");
    expect(result).toContain('class="markdown-code"');
    expect(result).toContain('class="markdown-table-scroll"');
  });
});
