import { expect, test } from "vitest";
import { compileNativeContext, compileNativeDraftContext, selectNativeDraftContext, validateNativeReferences, validateNativeReferenceEdit, nativeExecutionLocks, nativeReferenceSignature, graphContextTargets } from "../src/native-references";
import type { NativeReference } from "../src/types";
const reference = (source: string, target: string): NativeReference => ({ source, target, depth: "node", excluded: false });

test("reference acknowledgement compares content, not object field or independent edge order", () => {
  const first = reference("a", "b"), second = reference("c", "d");
  const reordered = { excluded: first.excluded, depth: first.depth, target: first.target, source: first.source };
  expect(nativeReferenceSignature([first, second])).toBe(nativeReferenceSignature([second, reordered]));
  expect(nativeReferenceSignature([first])).not.toBe(nativeReferenceSignature([{ ...first, depth: "full" }]));
  expect(nativeReferenceSignature([first])).not.toBe(nativeReferenceSignature([{ ...first, excluded: true }]));
});

test("reference editing locks affected running ancestry without locking independent branches", () => {
  const ids = ["a", "b", "running", "c", "d"];
  const structural = [{ source: "b", target: "running" }];
  const before = [reference("a", "b")];
  const edit = (next: NativeReference[]) => validateNativeReferenceEdit(ids, structural, before, next, ["running"]);
  expect(() => edit([...before, reference("c", "d")])).not.toThrow();
  expect(() => edit(before.map(edge => ({ ...edge, depth: "full" })))).toThrow("Wait for native execution");
  expect(() => edit([])).toThrow("Wait for native execution");
  expect(() => edit([...before, reference("running", "d")])).toThrow("Wait for native execution");
  expect(() => edit([...before, reference("c", "running")])).toThrow("Wait for native execution");
  expect(() => edit([...before].reverse())).not.toThrow();
  expect(() => validateNativeReferenceEdit(ids, [], before, [], [])).not.toThrow();
  expect(() => validateNativeReferenceEdit(ids, [], before, [reference("b", "running")], ["running"])).toThrow("Wait for native execution");
  const shallow = [reference("b", "running")];
  expect(() => validateNativeReferenceEdit(ids, [], [...before, ...shallow], shallow, ["running"])).not.toThrow();
});

test("paused execution uses its exact anchor and missing anchors protect only that session", () => {
  const turns = ["a", "b"].map(id => ({ id, sessionId: "s", question: id, answer: id, messageIds: [id], running: false, truncated: false }));
  const transcript = { sessionId: "s", messages: [], omittedMessages: 0, run: { status: "paused" as const, startMessageId: "b" } };
  expect(nativeExecutionLocks(turns, [transcript])).toEqual(["s:b"]);
  expect(nativeExecutionLocks(turns, [{ ...transcript, run: { status: "running", startMessageId: "missing" } }])).toEqual(["s:a", "s:b"]);
  expect(nativeExecutionLocks(turns, [{ ...transcript, run: { status: "completed" } }])).toEqual([]);
});

test("unsent multi-source context preserves exact depths and deduplicates real ancestors without a fake turn", () => {
  const turns = ["a", "b", "c"].map(id => ({ id, sessionId: "s", question: `Question ${id}`, answer: `Answer ${id}`, messageIds: [id], running: false, truncated: false }));
  const edges = [{ source: "s:a", target: "s:b" }];
  const sources = [{ source: "s:b", depth: "full" as const, excluded: false }, { source: "s:a", depth: "node" as const, excluded: false }, { source: "s:c", depth: "node" as const, excluded: true }];
  const compiled = compileNativeDraftContext(turns, edges, [], sources);
  expect(compiled.nodeIds).toEqual(["s:a", "s:b"]);
  expect(compiled.text.match(/Answer a/g)).toHaveLength(1);
  expect(compiled.text).not.toContain("Question c");
  expect(compiled.text).not.toContain("draft");
  expect(compileNativeDraftContext(turns, edges, [], [{ source: "s:b", depth: "node", excluded: false }]).nodeIds).toEqual(["s:b"]);
  expect(turns).toHaveLength(3);
});

test("draft compilation uses the same exclusion, incomplete evidence and budget safeguards as native turns", () => {
  const turns = ["a", "b"].map(id => ({ id, sessionId: "s", question: id, answer: `Evidence ${id}`, messageIds: [id], running: false, truncated: false }));
  const sources = [{ source: "s:b", depth: "full" as const, excluded: false }], edge = { source: "s:a", target: "s:b" };
  expect(compileNativeDraftContext(turns, [edge], [{ ...edge, depth: "full", excluded: true }], sources).nodeIds).toEqual(["s:b"]);
  expect(() => compileNativeDraftContext([{ ...turns[1]!, running: true }], [], [], sources)).toThrow("incomplete");
  expect(() => compileNativeDraftContext([{ ...turns[1]!, truncated: true }], [], [], sources)).toThrow("incomplete");
  expect(() => compileNativeDraftContext([{ ...turns[1]!, answer: "x".repeat(40001) }], [], [], sources)).toThrow("budget");
  expect(() => selectNativeDraftContext(turns, [], [], [...sources, ...sources])).toThrow("Invalid draft");
  expect(() => selectNativeDraftContext(turns, [], [], [{ source: "missing", depth: "node", excluded: true }])).toThrow("no longer exists");
  expect(compileNativeDraftContext(turns, [], [], [])).toEqual({ text: "", nodeIds: [] });
});

test("allows multiple independent parents and rejects references to absent nodes", () => {
  expect(() => validateNativeReferences(["a", "b", "c"], [], [reference("a", "c"), reference("b", "c")])).not.toThrow();
  expect(() => validateNativeReferences(["a"], [], [reference("missing", "a")])).toThrow("unavailable");
});

test("reference budget and self loops fail before graph traversal", () => {
  expect(() => validateNativeReferences(["a"], [], [reference("a", "a")])).toThrow("Self reference");
  expect(() => validateNativeReferences(["a", "b"], [], Array.from({ length: 2001 }, () => reference("a", "b")))).toThrow("Reference limit");
});

test("node and full references compile different ancestry, deduplicate parents and honor exclusions", () => {
  const turns = ["a", "b", "c"].map(id => ({ id, sessionId: "s", question: `Question ${id}`, answer: `Answer ${id}`, messageIds: [id], running: false, truncated: false }));
  const chain = [{ source: "s:a", target: "s:b" }];
  const shallow = compileNativeContext(turns, chain, [reference("s:b", "s:c")], "s:c");
  expect(shallow.nodeIds).toEqual(["s:b", "s:c"]);
  const full = compileNativeContext(turns, chain, [{ ...reference("s:b", "s:c"), depth: "full" }, reference("s:a", "s:c")], "s:c");
  expect(full.nodeIds).toEqual(["s:a", "s:b", "s:c"]);
  expect(full.text.match(/Answer a/g)).toHaveLength(1);
  const excluded = compileNativeContext(turns, chain, [{ ...reference("s:b", "s:c"), excluded: true }], "s:c");
  expect(excluded.nodeIds).toEqual(["s:c"]);
});
test("reference cycles include native structural ancestry; exclusion removes context participation", () => {
  const chain = [{ source: "a", target: "b" }];
  expect(() => validateNativeReferences(["a", "b"], chain, [reference("b", "a")])).toThrow("cycle");
  expect(() => validateNativeReferences(["a", "b"], chain, [{ ...reference("b", "a"), excluded: true }])).not.toThrow();
  expect(() => validateNativeReferences(["a", "b"], [], [reference("a", "b"), reference("a", "b")])).toThrow("Duplicate");
});

test("native ancestry is selected explicitly and a reference can exclude or shorten a chain", () => {
  const turns = ["a", "b", "c"].map(id => ({ id, sessionId: "s", question: `Question ${id}`, answer: `Answer ${id}`, messageIds: [id], running: false, truncated: false }));
  const chain = [{ source: "s:a", target: "s:b" }, { source: "s:b", target: "s:c" }];
  expect(compileNativeContext(turns, chain, [], "s:c").nodeIds).toEqual(["s:a", "s:b", "s:c"]);
  expect(compileNativeContext(turns, chain, [{ ...reference("s:b", "s:c"), excluded: true }], "s:c").nodeIds).toEqual(["s:c"]);
  expect(compileNativeContext(turns, chain, [reference("s:b", "s:c")], "s:c").nodeIds).toEqual(["s:b", "s:c"]);
});

test("all canvas turns use graph control, including roots and uncompiled descendants", () => {
  const turns = ["a", "b", "c"].map(id => ({ id, sessionId: "s", question: id, answer: id, messageIds: [id], running: false, truncated: false, ...(id === "b" ? { compiled: true } : {}) }));
  expect(graphContextTargets(turns)).toEqual(["s:a", "s:b", "s:c"]);
  expect(graphContextTargets(turns.map(turn => ({ ...turn, compiled: false })))).toEqual(["s:a", "s:b", "s:c"]);
  expect(graphContextTargets([])).toEqual([]);
});

test("selected tool evidence is retained as data, never silently dropped from a full turn", () => {
  const turn = { id: "user", sessionId: "s", question: "Read evidence", answer: "Conclusion", messageIds: ["user", "tool"], running: false, truncated: false, toolEvidence: [{ messageId: "tool", text: "AUTHORITATIVE_TOOL_FACT" }] };
  expect(compileNativeContext([turn], [], [], "s:user").text).toContain("Tool evidence (tool):\nAUTHORITATIVE_TOOL_FACT");
});

test("attachment-bearing evidence cannot silently become a text-only reference", () => {
  const base = { sessionId: "s", answer: "Answer", running: false, truncated: false };
  const turns = [
    { ...base, id: "file", question: "Read the attached evidence", messageIds: ["file"], attachments: [{ id: "native-file", name: "Evidence.pdf", mimeType: "application/pdf", size: 100 }] },
    { ...base, id: "target", question: "Use the evidence", messageIds: ["target"] },
  ];
  expect(() => compileNativeContext(turns, [], [reference("s:file", "s:target")], "s:target")).toThrow("file contents cannot be silently omitted");
  expect(() => compileNativeContext(turns, [], [], "s:file")).toThrow("Native attachment context");
  expect(compileNativeContext(turns, [], [{ ...reference("s:file", "s:target"), excluded: true }], "s:target").nodeIds).toEqual(["s:target"]);
});

test("native materials include authoritative text and raw revision, while stale or partial evidence rejects", () => {
  const attachment = { id: "file", name: "Evidence.txt", mimeType: "text/plain", size: 10 };
  const turn = { id: "user", sessionId: "s", question: "Read evidence", answer: "Answer", messageIds: ["user"], running: false, truncated: false, attachments: [attachment] };
  const key = JSON.stringify(["s", "user", "file"]), revision = "a".repeat(64);
  const evidence = { id: "file", name: "Evidence.txt", text: "Actual material contents", revision, truncated: false };
  const compiled = compileNativeContext([turn], [], [], "s:user", new Map([[key, evidence]]));
  expect(compiled.text).toContain("Actual material contents");
  expect(compiled.text).toContain(`Source revision: ${revision}`);
  for (const patch of [{ id: "foreign" }, { name: "Renamed.txt" }, { revision: "invalid" }, { truncated: true }, { text: "" }]) {
    expect(() => compileNativeContext([turn], [], [], "s:user", new Map([[key, { ...evidence, ...patch }]]))).toThrow("incomplete or changed");
  }
  expect(compileNativeContext([turn], [], [], "s:user", new Map([[key, { ...evidence, revision: "b".repeat(64) }]])).text).not.toBe(compiled.text);
});
