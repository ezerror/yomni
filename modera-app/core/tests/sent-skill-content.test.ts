import { describe, expect, it } from "vitest";
import { sentSkillParts } from "../apps/desktop/src/renderer/src/features/chat/sent-skill-content";

describe("sent skill presentation", () => {
  it("replaces the generated instruction in a sent message while preserving surrounding text", () => {
    expect(
      sentSkillParts(
        "before \nUse the find-skills skill for this request. First call skill_execute with skill=modera.find-skills, then follow its instructions.\n after",
      ),
    ).toEqual([
      { text: "before " },
      {
        text: "Use the find-skills skill for this request. First call skill_execute with skill=modera.find-skills, then follow its instructions.",
        skill: { id: "modera.find-skills", name: "find-skills" },
      },
      { text: " after" },
    ]);
  });

  it("leaves ordinary messages unchanged", () => {
    expect(sentSkillParts("hello")).toEqual([{ text: "hello" }]);
  });
  it("keeps namespaced directory IDs in the inline skill token", () => {
    expect(
      sentSkillParts(
        "Use the Analyze skill for this request. First call skill_execute with skill=helloagents/analyze, then follow its instructions.",
      )[0]?.skill,
    ).toEqual({ name: "Analyze", id: "helloagents/analyze" });
  });
});
