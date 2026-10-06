import { describe, expect, it } from "vitest";
import { nativeSelectionSources } from "../src/native-selection";
import type { NativeTurn } from "../src/native-turns";

const turns: NativeTurn[] = ["a", "b"].map(id => ({ id, sessionId: "session", question: id, answer: "answer", messageIds: [id], running: false, truncated: false }));
describe("native multi-selection", () => {
  it("retains exact anchors and visible ancestor sources without duplicating identities", () => {
    expect(nativeSelectionSources(["session:a", "session:b", "session:a"], turns, new Set())).toEqual([
      { sessionId: "session", messageId: "a" }, { sessionId: "session", messageId: "b" },
    ]);
  });
  it("rejects a draft or material rather than silently dropping selected sources", () => {
    expect(() => nativeSelectionSources(["session:a", "draft:x"], turns, new Set())).toThrow("conversation nodes only");
  });
  it("rejects running and paused exact anchors", () => {
    expect(() => nativeSelectionSources(["session:a", "session:b"], turns, new Set(["session:b"]))).toThrow("finish");
    expect(() => nativeSelectionSources(["session:a", "session:b"], [{ ...turns[0]!, running: true }, turns[1]!], new Set())).toThrow("finish");
  });
  it("rejects single or over-budget selections", () => {
    expect(() => nativeSelectionSources(["session:a"], turns, new Set())).toThrow("2 and 16");
    expect(() => nativeSelectionSources(Array.from({ length: 17 }, (_, index) => String(index)), turns, new Set())).toThrow("2 and 16");
  });
});
