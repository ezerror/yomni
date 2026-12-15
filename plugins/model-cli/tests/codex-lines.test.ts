import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { codexLines } from "../src/codex-lineage";
import { splitTranscriptStreamLines } from "../src/transcript-lines";

const max = 16 * 1024 * 1024;
const signal = new AbortController().signal;
async function read(chunks: Buffer[], end?: number) {
  const result: string[] = [];
  for await (const line of codexLines(Readable.from(chunks), signal, end))
    result.push(line);
  return result;
}

it.each([true, false])(
  "rejects an oversized ordinary Codex row including a misleading compaction label (terminated: %s)",
  async (terminated) => {
    const head = Buffer.from(
      '{"type":"event_msg","payload":{"type":"compacted","message":"',
    );
    const input = Readable.from([
      head,
      Buffer.alloc(max, 97),
      Buffer.from('"}}' + (terminated ? "\n" : "")),
    ]);
    const next = codexLines(input, signal)
      .next()
      .then((r) => r.done);
    await expect(next).rejects.toThrow(/exceeds 16777216 byte limit/);
    expect(input.destroyed).toBe(true);
  },
);

it.each(["legacy", "paginated"])(
  "counts a %s checkpoint without including a later parent row",
  async (mode) => {
    const prefix =
      mode === "legacy"
        ? '{"type":"compacted","payload":{'
        : '{"timestamp":"2026-10-27","ordinal":23,"type":"compacted","payload":{';
    const opening = Buffer.from("中文😀\r\n" + prefix + '"text":"');
    const body = Buffer.alloc(max, 97);
    const closing = Buffer.from('"}}\r\n');
    const bytes = opening.length + body.length + closing.length;
    const chunks = [
      opening.subarray(0, 2),
      opening.subarray(2),
      body,
      Buffer.concat([closing, Buffer.from("later\n")]),
    ];
    const result = await read(chunks, bytes);
    expect(result.map((row) => row.length)).toEqual([5, prefix.length + 2]);
    expect(result).toEqual(["中文😀\r", prefix + "}}"]);
    await expect(read(chunks, bytes - 1)).rejects.toThrow();
  },
);

it("keeps an ordinary row at the limit and rejects an incomplete multibyte tail over budget", async () => {
  const row = Buffer.alloc(max, 97);
  expect((await read([row, Buffer.from("\n")]))[0]!.length).toBe(max);
  await expect(
    read([row.subarray(2), Buffer.from([0xf0, 0x9f])]).then(
      (lines) => lines.length,
    ),
  ).rejects.toThrow(/byte limit/);
});

it("stops framing on cancellation within one decoded block", async () => {
  const controller = new AbortController();
  const stream = Readable.from([Buffer.from("first\nsecond\n")]);
  const lines = codexLines(stream, controller.signal);
  expect((await lines.next()).value).toBe("first");
  controller.abort();
  await expect(lines.next()).rejects.toMatchObject({ name: "AbortError" });
  expect(stream.destroyed).toBe(true);
});

it("counts a discarded record once across chunks and resumes with a split surrogate pair", async () => {
  const heads: string[] = [];
  const records = [];
  for await (const record of splitTranscriptStreamLines(
    Readable.from(["big\ud83d", "\ude00", "xxxx", "yyy\n\ud83d", "\ude00"]),
    5,
    (head) => {
      heads.push(head);
      return "omitted";
    },
  ))
    records.push(record);
  expect(heads).toEqual(["big😀"]);
  expect(records).toEqual([
    { line: "omitted", byteLength: 15, terminated: true },
    { line: "😀", byteLength: 4, terminated: false },
  ]);
});
