import { resolve } from "node:path";
import { expect, it } from "vitest";
import { sessionRecord, type HistoryAgent } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

const root = resolve("preview");
function row(text: string, agent: HistoryAgent = "codex") {
  return sessionRecord(agent, root, resolve(root, "history.jsonl"), "session", new Date(0), {
    messages: [
      { role: "user", text: "Give a summary" },
      { role: "assistant", text },
    ],
  });
}

it.each([
  ["codex", "~~~sh\nsecret-output\n~~~\n- [x] **Ready**\nMore details", "Ready"],
  ["claude", "## _Done_, see [the PR](https://example.test/wiki/(test)) now", "Done, see the PR now"],
  ["kimi", "1. ~~Old~~ **new**\nRemaining tasks", "Old new"],
  ["kiro", "Files src/**/*.ts **/*.js *.ts,*.js snake_case_name", "Files src/**/*.ts **/*.js *.ts,*.js snake_case_name"],
  ["grok", "~~~\nonly code\n~~~", "Give a summary"],
  ["copilot", "----\r\n> 通过 *测试*。\n详情", "通过 测试。"],
  ["opencode", "a".repeat(199) + "🐈 tail", "a".repeat(199) + "…"],
  ["pi", "Reviewed <heartbeat>internal</heartbeat> changes.\nNew line", "Reviewed changes."],
] as const)("uses the first readable line of %s and retains the raw reply", (agent, text, preview) => {
  const record = row(text, agent);
  expect(record.entry.preview).toBe(preview);
  expect(record.entry.previewRole).toBe(agent === "grok" ? "user" : "assistant");
  expect(record.messages[1]?.text).toBe(text);
});

it("keeps attachments out of the user preview without flattening the original", () => {
  const text = "# Files mentioned by the user:\n## screenshot.png: local.png\n## My request:\n**First**\nFollow-up";
  const record = sessionRecord("codex", root, "thread", "id", new Date(0), {
    messages: [{ role: "user", text }],
  });
  expect(record.entry).toMatchObject({ title: "First Follow-up", previewRole: "user", preview: "First" });
  expect(record.messages[0]?.text).toBe(text);
});

it("can still search later lines and fenced content after committing an abbreviated preview", async () => {
  const text = "Summary\n~~~sh\nfind-in-code\n~~~\nfind-in-last-line";
  const record = row(text);
  const history = new SessionHistory(async () => ({ records: [record], partial: false }));
  const context = { signal: new AbortController().signal };
  try {
    await history.refresh(context, ["codex"]);
    for (const term of ["find-in-code", "find-in-last-line"]) {
      const page = history.page({ text: term, agents: ["codex"] }, context);
      expect(page.entries[0]).toMatchObject({ preview: "Summary", match: expect.stringContaining(term) });
    }
    expect(history.details(record.entry.key).messages.at(-1)?.text).toBe(text);
  } finally {
    history.close();
  }
});
