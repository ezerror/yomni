import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MessageMarkdown } from "../ui/features/chat/MessageMarkdown";
import { codeText } from "../ui/features/chat/MarkdownElements";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "zh" } }),
}));
vi.mock("@yomni/ui-runtime", () => ({
  MermaidDiagram: ({ children }: { children: React.ReactNode }) => children,
  PreviewLink: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => createElement("a", { href }, children),
}));
vi.mock("../ui/features/chat/MarkdownImage", () => ({
  isLocalImage: () => false,
  MarkdownImage: ({ src, alt }: { src: string; alt: string }) =>
    createElement("img", { src, alt }),
}));

const render = (content: string) =>
  renderToStaticMarkup(createElement(MessageMarkdown, { content }));
describe("message Markdown", () => {
  it("preserves canonical conversation links and removes non-navigation Yomni URLs", () => {
    const url = "yomni://conversations/c43933c1-0d3b-4a6d-b218-9d9a0f9c942e?message=one";
    expect(render(`[open](${url})`)).toContain(`href="${url}"`);
    expect(render(`[unsafe](${url}&command=send)`)).not.toContain("yomni://");
  });
  it("preserves soft and explicit line breaks without adding breaks to code", () => {
    const html = render(
      "One\n**Two**  \nThree\n\n```text\ncode one\ncode two\n```",
    );
    expect(html).toContain("<p>One<br/>\n<strong>Two</strong><br/>\nThree</p>");
    expect(html.match(/<br\/>/g)).toHaveLength(2);
    expect(html).toContain("code one\ncode two");
  });
  it("keeps historical text inside custom wrappers readable", () => {
    expect(
      render(
        "<proposed_plan>\n# Existing plan\n\nKeep the saved content.\n</proposed_plan>",
      ),
    ).toContain("Keep the saved content.");
  });
  it("marks Chinese paragraphs including nested inline content for prose spacing", () => {
    expect(
      render("第一段。\n\nSecond **中文** paragraph.").match(
        /data-markdown-han-text="true"/g,
      ),
    ).toHaveLength(2);
    expect(render("English only.")).not.toContain("data-markdown-han-text");
  });
  it("preserves normal Markdown layout when visualization rendering is enabled", () => {
    const content =
      'A paragraph.\n\n- One\n- Two\n\n```text\nvisualize{"path":"example.html"}\n```';
    expect(
      renderToStaticMarkup(
        createElement(MessageMarkdown, { content, embeds: true }),
      ),
    ).toBe(render(content));
  });
  it("renders inline and display math while keeping code and invalid formulas readable", () => {
    const html = render(
      "Inline $x^2$\n\n$$\n\\frac{1}{2}\n$$\n\n`$raw$`\n\n$\\unknowncommand$",
    );
    expect(html).toContain('class="katex"');
    expect(html).toContain("katex-display");
    expect(html).toContain("<code>$raw$</code>");
    expect(html).toContain("\\unknowncommand");
  });
  it("highlights known languages, preserves unknown languages and Mermaid source", () => {
    expect(render("```typescript\nconst answer = 42;\n``` ")).toContain(
      "hljs-keyword",
    );
    expect(render("```unknown-language\n<raw>\n```")).toContain("&lt;raw&gt;");
    const diagram = render("```mermaid\ngraph LR\nA-->B\n```");
    expect(diagram).toContain("language-mermaid");
    expect(diagram).toContain("A--&gt;B");
    expect(diagram).not.toContain("hljs-");
  });
  it("copies the original text from highlighted nested spans", () => {
    expect(
      codeText([
        createElement("span", { key: "1" }, "const"),
        " answer = ",
        createElement("span", { key: "2" }, "42"),
        ";\n",
      ]),
    ).toBe("const answer = 42;\n");
  });
  it("keeps GFM and escapes HTML rather than executing it", () => {
    const html = render(
      "| A | B |\n| - | - |\n| 1 | 2 |\n\n- [x] Done\n\n~~deleted~~\n\n<script>alert(1)</script>",
    );
    expect(html).toContain("markdown-table-scroll");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("<del>deleted</del>");
    expect(html).not.toContain("<script>");
  });
});
