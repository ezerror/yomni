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
