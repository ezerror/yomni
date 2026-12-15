import assert from "node:assert/strict";

// Orca can update individual text rows. Yomni emits a single append-only
// draft per channel. Compare the final visible text of both programs.
export async function comparePiBlocks(upstream, local) {
  const { PiRpcMessages } = await upstream.import(
    "/src/main/pi/rpc/rpc-messages.ts",
  );
  const { PiRpcContextUsage } = await upstream.import(
    "/src/main/pi/rpc/rpc-context-usage.ts",
  );
  const { PiAssistantBlocks } = await local.import(
    "/src/pi/assistant-blocks.ts",
  );
  const sizes = [1, 2, 127, 128, 129, 160];
  const modes = ["late", "reverse", "snapshot", "end-only"];
  let tested = 0;
  for (const count of sizes)
    for (const mode of modes) {
      const reference = new PiRpcMessages("p", new PiRpcContextUsage());
      const candidate = new PiAssistantBlocks();
      const rows = new Map();
      const closed = new Set();
      const draft = { assistant: "", reasoning: "" };
      const compare = (frame, deltas) => {
        for (const event of reference.message(frame, 1)) {
          if (event.type === "text.delta") {
            const previous = rows.get(event.item.id);
            rows.set(event.item.id, {
              channel: event.channel,
              text: (previous?.text ?? "") + event.text,
            });
          } else if (event.type === "text.close") {
            assert(!closed.has(event.item.id));
            closed.add(event.item.id);
            if (event.text !== undefined)
              rows.get(event.item.id).text = event.text;
          }
        }
        for (const event of deltas) {
          assert(["text-delta", "thinking-delta"].includes(event.type));
          draft[event.type === "text-delta" ? "assistant" : "reasoning"] +=
            event.text;
        }
      };
      const update = (e) =>
        compare(
          { type: "message_update", assistantMessageEvent: e },
          candidate.update(e),
        );
      compare({ type: "message_start" }, []);
      const blocks = Array.from({ length: count }, (_, index) => {
        const type = mode === "late" || index % 3 !== 1 ? "text" : "thinking";
        return { type, [type]: "段" + index + "!" };
      });
      if (mode !== "snapshot") {
        for (const [contentIndex, block] of blocks.entries()) {
          if (mode === "end-only")
            update({
              type: block.type + "_end",
              contentIndex,
              content: block[block.type],
            });
          else
            update({
              type: block.type + "_delta",
              contentIndex,
              delta: "段" + contentIndex,
            });
        }
      }
      if (mode === "late")
        update({ type: "text_delta", contentIndex: 0, delta: "!" });
      if (mode === "reverse") {
        for (const [contentIndex, block] of [...blocks.entries()].reverse())
          update({
            type: block.type + "_end",
            contentIndex,
            content: block[block.type],
          });
      }
      const content = mode === "late" ? [] : blocks;
      compare(
        { type: "message_end", message: { role: "assistant", content } },
        candidate.finish(content),
      );
      assert.equal(closed.size, count);
      assert.equal(rows.size, count);
      for (const key of Object.keys(draft)) {
        const expected = [...rows.values()]
          .filter((row) => row.channel === key)
          .map((row) => row.text)
          .join("\n");
        assert.equal(draft[key], expected, mode + " " + count + " " + key);
      }
      tested++;
    }
  return { tested, sizes, modes };
}
