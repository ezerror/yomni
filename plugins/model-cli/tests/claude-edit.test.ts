import { expect, it } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { claudeEditBase, claudeReplacement } from "../src/protocols/claude-edit";
import { harnessTurnInput } from "../src/protocols/session-input";

const first = { id: "one", role: "user" as const, content: "keep", createdAt: "" };
const seed = {
  signal: new AbortController().signal, runId: "seed", messages: [first],
} as unknown as ModelRequest;
const prior = {
  ...harnessTurnInput(seed).checkpoint,
  threadId: "c4e43865-d6f5-4062-b180-78b99024d42c",
  claudeEntryId: "319545c4-8a20-4675-9b1e-3770d95d6335",
};
const answer = { ...first, id: "reply", role: "assistant" as const, content: "kept reply", sourceRunId: seed.runId };
const obsolete = { ...first, id: "two", content: "old" };
const input = harnessTurnInput({ ...seed, messages: [first, answer, obsolete] }, prior);
const edit = claudeEditBase({ ...seed, messages: [first, answer, obsolete] }, input)!;
const saved = { threadId: prior.threadId, ...input.checkpoint, claudeEdit: edit };
const replacement = { ...first, id: "new", content: "revised", previousLinkIds: ["two"] };
const request = { ...seed, messages: [first, answer, replacement] };

it("sends only the revision when the native branch retains the preceding reply", () => {
  const fork = claudeReplacement(request, saved);
  expect(fork?.entryId).toBe(prior.claudeEntryId);
  expect(fork?.input.text).toBe("revised");
  expect(fork?.input.messages).toEqual([replacement]);
});

it.each([
  [{ ...first, content: "changed" }, answer, replacement],
  [first, { ...answer, content: "changed reply" }, replacement],
  [first, answer, obsolete, replacement],
  [first, answer, { ...replacement, previousLinkIds: ["different"] }],
  [first, answer, { ...replacement, contextMode: "compiled" as const }],
].map(messages => ({ messages })))("does not fork an unrelated or rewritten history %#", ({ messages }) => {
  expect(claudeReplacement({ ...seed, messages }, saved)).toBeUndefined();
});

it.each<ThreadBinding>([
  { ...saved, pending: true },
  { ...saved, requireSameThread: true },
  { ...saved, claudeEdit: { ...edit, retained: { ...prior, claudeEntryId: "msg_model_id" } } },
  { ...saved, claudeEdit: { ...edit, retained: { ...prior, historyHash: "mismatch" } } },
  { ...saved, claudeEdit: { ...edit, retained: { ...prior, threadId: "" } } },
])("does not fork from uncertain or invalid native state %#", binding => {
  expect(claudeReplacement(request, binding)).toBeUndefined();
});
