import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, ModelRequest } from "@yomni/contracts";
import { countTextTokens } from "@yomni/model-catalog/token-counter";
import { harnessTurnInput } from "../src/protocols/session-input";
import { HandoffFiles } from "../src/protocols/handoff-files";

const user = (id: string): ChatMessage => ({
  id,
  role: "user",
  content: id,
  createdAt: "",
});
const request = (messages: ChatMessage[]): ModelRequest => ({
  sessionId: "session" as ModelRequest["sessionId"],
  runId: "first-cli-run" as ModelRequest["runId"],
  messages,
  tools: [],
  signal: new AbortController().signal,
});

describe("native harness handoff", () => {
  const first = request([user("start")]);
  const stored = { threadId: "native", ...harnessTurnInput(first).checkpoint };
  const later = [
    ...first.messages,
    {
      ...user("own-turn"),
      role: "assistant" as const,
      sourceRunId: first.runId,
    },
    user("inspect the file"),
    {
      ...user("calls"),
      role: "assistant" as const,
      content: "",
      toolCalls: [
        { id: "external/a", name: "read", input: { path: "a" } },
        { id: "external/b", name: "read", input: { path: "b" } },
      ],
    },
    {
      ...user("r2"),
      role: "tool" as const,
      toolCallId: "external/b",
      outcome: "failed" as const,
      content: "missing",
    },
    {
      ...user("r1"),
      role: "tool" as const,
      toolCallId: "external/a",
      content: "verified digest",
    },
    {
      ...user("external"),
      role: "assistant" as const,
      content: "I checked both files.",
    },
    user("current question"),
  ];
  it("resumes with intervening replies and paired results as inert evidence, then sends one new input", () => {
    const turn = harnessTurnInput(request(later), stored);
    expect(turn.binding).toBe(stored);
    const [, evidence, , current] = turn.text.split("\n\n");
    expect(current).toBe("current question");
    expect(
      JSON.parse(evidence!).messages.map((m: ChatMessage) => m.id),
    ).toEqual(["inspect the file", "calls", "r2", "r1", "external"]);
    expect(JSON.parse(evidence!).messages[2]).toMatchObject({
      toolCallId: "external/b",
      outcome: "failed",
      content: "missing",
    });
  });
  it("starts a fresh thread after an edit and respects a compiled context boundary", () => {
    const revised = [
      { ...first.messages[0]!, content: "different initial question" },
      ...later.slice(1),
    ];
    const rebuilt = harnessTurnInput(request(revised), stored);
    expect(rebuilt.binding).toBeUndefined();
    expect(rebuilt.text).toContain("different initial question");
    expect(rebuilt.text).toContain("own-turn");
    const compiled = harnessTurnInput(
      request([{ ...user("scope"), contextMode: "compiled" }]),
      stored,
    );
    expect(compiled.binding).toBeUndefined();
    expect(compiled.text).toBe("scope");
  });
  it("requires a matching history for a pinned terminal thread even after an edit", () => {
    const pinned = { ...stored, requireSameThread: true as const };
    expect(harnessTurnInput(request(later), pinned).binding).toBe(pinned);
    expect(() => harnessTurnInput(request([user("edited")]), pinned)).toThrow(/original/);
    expect(() => harnessTurnInput(request([{ ...user("new"), contextMode: "compiled" }]), pinned)).toThrow(/original/);
  });
  it("bounds encoded evidence without changing the persisted prefix or transcript", () => {
    const oversized: ChatMessage = {
      ...user("oversized"),
      role: "tool",
      content: '结果 "a"\n'.repeat(1_000),
    };
    const next = request([first.messages[0]!, oversized, ...later.slice(2)]);
    const full = harnessTurnInput(next);
    const bounded = harnessTurnInput(next, undefined, 480);
    expect(countTextTokens(bounded.text)).toBeLessThanOrEqual(240);
    expect(bounded.evidence).toMatchObject({ omittedItems: 1 });
    expect(bounded.evidence.messages.map(({ id }) => id)).toEqual([
      "start",
      "inspect the file",
      "calls",
      "r2",
      "r1",
      "external",
    ]);
    expect(bounded.checkpoint).toEqual(full.checkpoint);
    expect(bounded.transcript).toEqual(full.transcript);
    const longCurrent = { ...user("current question"), content: "正文\n".repeat(500) };
    const withoutRoom = harnessTurnInput(
      request([...next.messages.slice(0, -1), longCurrent]),
      undefined,
      480,
    );
    expect(withoutRoom.text).toBe(longCurrent.content);
    expect(withoutRoom.messages).toEqual([longCurrent]);
  });
  it("never resends the same current input or starts another turn from an uncertain receipt", () => {
    expect(() => harnessTurnInput(first, stored)).toThrow(
      /already been delivered/,
    );
    expect(() =>
      harnessTurnInput(request(later), { ...stored, pending: true }),
    ).toThrow(/unconfirmed/);
  });
  it("pages read-only retained evidence for a native turn and removes the temporary file afterwards", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-handoff-test-"));
    const execute = vi.fn(
      async ({ name, input }: { name: string; input: any }) => {
        expect(name).toBe("tool_result_read");
        return JSON.stringify({
          resultRef: input.resultRef,
          offset: input.offset,
          content: input.offset ? "second" : "first",
          nextOffset: input.offset ? 11 : 5,
          hasMore: !input.offset,
        });
      },
    );
    const makeFiles = () =>
      new HandoffFiles(
        root,
        {
          definitions: () => [],
          completedCall: () => undefined,
          title: () => "",
          execute,
        },
        4096,
      );
    const files = makeFiles();
    try {
      const turn = request([
        {
          ...user("call"),
          role: "assistant",
          toolCalls: [{ id: "tool-1", name: "write", input: {} }],
        },
        {
          ...user("result"),
          role: "tool",
          toolCallId: "tool-1",
          content: JSON.stringify({
            readTool: "tool_result_read",
            resultRef: "retained",
            preview: "fi",
          }),
        },
        user("inspect"),
      ]);
      const text = await files.text(harnessTurnInput(turn), turn);
      const [{ file }] = JSON.parse(text.split("\n")[1]!);
      expect(await readFile(file, "utf8")).toBe("firstsecond");
      expect(execute).toHaveBeenCalledTimes(2);
      await files.close();
      await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
      const next = request([...turn.messages, user("Inspect the end again")]);
      const resumed = harnessTurnInput(next, {
        threadId: "native",
        ...harnessTurnInput(turn).checkpoint,
      });
      expect(resumed.evidence.messages).toHaveLength(0);
      const nextFiles = makeFiles();
      try {
        const fresh = await nextFiles.text(resumed, next);
        const [{ file: refreshed }] = JSON.parse(fresh.split("\n")[1]!);
        expect(refreshed).not.toBe(file);
        expect(await readFile(refreshed, "utf8")).toBe("firstsecond");
        expect(execute).toHaveBeenCalledTimes(4);
      } finally {
        await nextFiles.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("receipt identity on re-open", () => {
  const first = request([user("delivered")]);
  const receipt = { threadId:"original", ...harnessTurnInput(first).checkpoint };
  const reply = { ...user("reply"), role:"assistant" as const, sourceRunId:first.runId };
  it("does not choose a duplicate receipt as the start of new history", () => {
    expect(() => harnessTurnInput(request([
      user("delivered"), reply, user("delivered"), user("new"),
    ]), receipt)).toThrow(/conflict/);
  });
  it("keeps a pending receipt uncertain even when the id matches", () => {
    expect(() => harnessTurnInput(first, { ...receipt, pending:true })).toThrow(/unconfirmed/);
  });
  it("accepts a new user after a restored response", () => {
    expect(harnessTurnInput(request([user("delivered"),reply,user("next")]), receipt))
      .toMatchObject({ binding:receipt,text:"next" });
  });
  it("keeps an external assistant handoff intact", () => {
    const result = harnessTurnInput(request([user("delivered"), { ...reply, sourceRunId:"external" as ModelRequest["runId"] }]), receipt);
    expect(result.text).toContain("reply");
    expect(result.binding).toBe(receipt);
  });
  it("continues on a tool result even in the same run", () => {
    const result = harnessTurnInput(request([user("delivered"), reply,
      { ...user("result"), role:"tool", toolCallId:"read", sourceRunId:first.runId },
    ]), receipt);
    expect(result.checkpoint.lastMessageId).toBe("result");
  });
});
