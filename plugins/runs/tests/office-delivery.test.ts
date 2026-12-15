import { it, expect } from "vitest";
import { officeDelivery, officeInput } from "../src/office-delivery";

it("keeps the original conversation while guiding only the current request", () => {
  const user = {
    id: "q",
    role: "user" as const,
    content: "report",
    createdAt: "today",
  };
  const input = officeInput([user, { ...user, role: "tool", content: "ok" }]);
  expect(input[0]?.content).toContain("office mode");
  expect(input[1]?.content).toBe("ok");
  expect(user.content).toBe("report");
});

it("delivers explicit file links without losing sources, code samples or original context", () => {
  const content = [
    "Done.",
    "[Report](<results/Q4 Report.docx>)",
    "- [Table](C:/repo/Q4%20Sales.xlsx)",
    "[Duplicate](Q4%20Sales.xlsx)",
    "[Source](https://example.com/x.pdf)",
    "[Outside](../notes.docx)",
    "```md",
    "[Example](ignored.xlsx)",
    "```",
  ].join("\n");
  const output = officeDelivery(content, "C:/repo");
  expect(output.artifacts).toEqual([
    { title: "Report", path: "results/Q4 Report.docx" },
    { title: "Table", path: "Q4 Sales.xlsx" },
  ]);
  expect(output.content).toBe(content);
  expect(output.artifactBody).toContain("[Source]");
  expect(output.artifactBody).toContain("[Example]");
  expect(output.artifactBody).not.toContain("[Report]");
  expect(officeDelivery("Just a reply")).toEqual({ content: "Just a reply" });
});

it("groups Office links across provider HTML breaks without rewriting prose or code", () => {
  const content = [
    "本季<br>复盘",
    "[一页简报](一页简报.docx)</br>",
    "[数据底稿](数据底稿.xlsx)</br>",
    "[管理层汇报](管理层汇报.pptx)",
    "1. [一页简报](一页简报.docx)<BR />[表](<资料/表 2.xlsx>)",
    "~~~", "[脚本](skip.py)<br>", "~~~",
    "[外部](https://example.org/x.xlsx)<br/>[越界](../x.docx)",
  ].join("\n");
  const result = officeDelivery(content);
  expect(result.artifacts?.map(a => a.path)).toEqual(["一页简报.docx", "数据底稿.xlsx", "管理层汇报.pptx", "资料/表 2.xlsx"]);
  expect(result.artifactBody).toBe(content.split("\n").filter((_, i) => !i || i > 4).join("\n"));
  expect(result.content).toBe(content);
});
