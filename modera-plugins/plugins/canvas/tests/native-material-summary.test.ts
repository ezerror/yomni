import { expect, test } from "vitest";
import { nextMaterialSummary } from "../src/native-material-summary";
import type { NativeMaterial } from "../src/types";
import { nativeTurns } from "../src/native-turns";

test("automatic material summaries wait for prior real native outcome, not just response text", () => {
  const materials: NativeMaterial[] = [{ attachmentId: "first", x: 0, y: 0, summary: { state: "started", sessionId: "native", messageId: "q" } }, { attachmentId: "next", x: 0, y: 0, summary: { state: "queued" } }];
  const transcript = { sessionId: "native", omittedMessages: 0, messages: [{ id: "q", role: "user" as const, text: "Summary" }, { id: "a", role: "assistant" as const, text: "Partial" }] };
  expect(nextMaterialSummary(materials, [])).toBeUndefined();
  expect(nextMaterialSummary(materials, nativeTurns(transcript))).toBeUndefined();
  expect(nextMaterialSummary(materials, nativeTurns({ ...transcript, run: { startMessageId: "q", status: "paused" } }))).toBeUndefined();
  expect(nextMaterialSummary(materials, nativeTurns({ ...transcript, live: { runId: "run", thinking: "", text: "" } }))).toBeUndefined();
  for (const status of ["completed", "cancelled", "failed", "interrupted"] as const) expect(nextMaterialSummary(materials, nativeTurns({ ...transcript, run: { startMessageId: "q", status } }))?.attachmentId).toBe("next");
});

test("claimed or uncertain jobs never restart and suspend the rest of the batch", () => {
  for (const summary of [{ state: "claimed" as const }, { state: "attention" as const, error: "Unknown startup" }]) {
    const materials: NativeMaterial[] = [{ attachmentId: "uncertain", x: 0, y: 0, summary }, { attachmentId: "next", x: 0, y: 0, summary: { state: "queued" } }];
    expect(nextMaterialSummary(materials, [])).toBeUndefined();
  }
  expect(nextMaterialSummary([{ attachmentId: "legacy", x: 0, y: 0 }], [])).toBeUndefined();
});
