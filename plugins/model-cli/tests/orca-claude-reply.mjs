import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { ClaudeReplyModel } from "../src/protocols/claude-reply-model.ts";
import { snapshotLines, transcriptCursor } from "../src/transcript-lines.ts";

export async function readClaudeTranscriptReplyModelAsync(path, keepReading) {
  const model = new ClaudeReplyModel();
  const signal = new AbortController().signal;
  for await (const line of snapshotLines(createReadStream(path), transcriptCursor(), signal)) {
    if (!keepReading()) return;
    model.observe(JSON.parse(line));
  }
  return model.reply;
}

// Compare the pending-turn result separately from the model retained for resume.
export async function compareClaudeReplies(upstream, temp) {
  const reference = await upstream.import("/src/shared/agent-hook-listener/providers/claude/transcripts/claude-transcript-reply-model.ts");
  const path = join(temp, "claude-switch.jsonl");
  const user = content => ({ type: "user", message: { content } });
  const answer = model => ({ type: "assistant", message: { model, content: "done" } });
  const tool = { type: "tool_result", content: "finished" };
  let count = 0;
  for (const current of [undefined, "old", "lead[1m]", "LEAD"]) {
    for (const first of [[], [answer("old")], [answer("old"), user("next")], [user("go"), answer("lead")]]) {
      for (const tail of [
        [user([tool, tool])], [user([tool, { type: "text", text: "next" }])],
        [answer("<synthetic>")], [{ ...answer("child"), isSidechain: true }],
        [user("<local-command-stdout>Changed</local-command-stdout>")],
        [answer("lead"), answer("")], [answer(" lead "), user([tool])],
        [user([]), answer(null)], [{ ...user("worker"), isSidechain: true }],
      ]) {
        const rows = [...first, ...tail];
        const local = new ClaudeReplyModel();
        local.observe({ type: "runtime-config", model: current });
        let selected = current;
        for (const row of rows) {
          local.observe(row);
          await writeFile(path, JSON.stringify(row) + "\n");
          const model = await reference.readClaudeTranscriptReplyModelAsync(path, () => true);
          if (model) selected = reference.claudeReplyModelChange(selected, model) ?? selected;
        }
        const body = rows.map(row => JSON.stringify(row)).join("\r\n");
        await writeFile(path, body + (count % 2 ? "\r\n" : ""));
        const reply = await reference.readClaudeTranscriptReplyModelAsync(path, () => true);
        assert.deepEqual([local.reply, local.current], [reply, selected], JSON.stringify({ current, rows }));
        count++;
      }
    }
  }
  return count;
}
