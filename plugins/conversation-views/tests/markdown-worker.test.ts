import { describe, it, expect } from "vitest";
import { parseMarkdown } from "../ui/features/chat/markdown-parse";

const parse = (content: string, knownKeys: string[] = []) => {
  const result = parseMarkdown({ id: 1, content, knownKeys });
  if ("error" in result) throw new Error(result.error);
  return result;
};
describe("Markdown worker document semantics and stable blocks", () => {
  it("keeps source line breaks in prose during incremental rendering", () => {
    const initial = parse("One\nTwo\n\n**Three**");
    const update = parse("One\nTwo\n\n**Three**  \nFour", initial.keys);
    expect(initial.blocks[0]?.node).toMatchObject({
      tagName: "p",
      children: expect.arrayContaining([
        expect.objectContaining({ type: "element", tagName: "br" }),
      ]),
    });
    expect(update.prefix).toBe(1);
    expect(JSON.stringify(update.blocks)).toContain('"tagName":"br"');
  });
  it("returns only changed blocks and resolves definitions arriving later", () => {
    const first = parse("Stable paragraph.\n\n[reference][target]");
    const next = parse(
      "Stable paragraph.\n\n[reference][target]\n\n[target]: https://example.com",
      first.keys,
    );
    expect(next.prefix).toBe(1);
    expect(JSON.stringify(next.blocks)).toContain(
      '"href":"https://example.com"',
    );
    expect(parse("Replacement.", next.keys).prefix).toBe(0);
  });
  it("preserves GFM tables, nested lists, math and syntax highlighting", () => {
    const result = JSON.stringify(
      parse(
        "| A | B |\n| - | - |\n| 1 | 2 |\n\n- first\n  - nested\n\n$x^2$\n\n```typescript\nconst n = 42;\n```\n\n```unknown-language\nraw\n```",
      ),
    );
    for (const expected of [
      '"table"',
      '"ul"',
      '"katex"',
      '"hljs-keyword"',
      "raw",
    ])
      expect(result).toContain(expected);
  });
  it("omits raw HTML and bounds highlighting without truncating huge code", () => {
    const code = "const value = 123;\n".repeat(3000);
    const result = JSON.stringify(
      parse(`<script>alert(1)</script>\n\n\`\`\`js\n${code}\`\`\``),
    );
    expect(result).not.toContain('"raw"');
    expect(result).not.toContain("hljs-keyword");
    expect(result).toContain(JSON.stringify(code).slice(1, -1));
  });
});
