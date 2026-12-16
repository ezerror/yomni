import { afterEach, beforeEach, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { zstdCompressSync } from "node:zlib";
import { codexTurnMessages, readCodexHistory } from "../src/protocols/codex-history-items";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

const parent = "01a17c7f-6f58-7a73-b87a-a8702ff2da17";
const child = "01a17c81-30d1-72f0-b84e-002ddfe6fd47";
const signal = new AbortController().signal;
let home: string, source: string, branch: string, prefix: string;
const name = (id: string) => "rollout-2026-10-27T00-00-00-" + id + ".jsonl";
const metadata = (id: string, history_base?: unknown) =>
  ({ type: "session_meta", payload: { id, history_mode: "paginated", history_base, cwd: home } });
const text = (id: string, prompt: string) => ({
  type: "event_msg", payload: { type: "item_completed", turn_id: id, item: {
    type: "UserMessage", id: "item", content: [{ type: "text", text: prompt }],
  } },
});
function lines(rows: object[], start = 0) {
  return rows.map((row, index) => JSON.stringify({ ordinal: start + index, ...row })).join("\r\n") + "\r\n";
}
function base(changes: object = {}) {
  return { thread_id: parent, end_ordinal_exclusive: 2, end_byte_offset: Buffer.byteLength(prefix), ...changes };
}
const writeChild = (changes: object = {}) =>
  writeFile(branch, lines([metadata(child, base(changes)), text("second", "分支")], 2));
const read = () => readCodexHistory(branch, child, signal);
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "yomni-lineage-"));
  source = join(home, ".codex", "archived_sessions", name(parent));
  branch = join(home, ".codex", "sessions", "2026", "10", "27", name(child));
  await mkdir(dirname(source), { recursive: true });
  await mkdir(dirname(branch), { recursive: true });
  prefix = lines([metadata(parent), text("first", "原文 🎨")]);
  await writeFile(source, prefix);
  await writeChild();
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

it.each([false, true])("uses decoded byte and ordinal boundaries, including CRLF and UTF-8 (compressed=%s)", async compressed => {
  await appendFile(source, lines([text("third", "later")], 2));
  if (compressed) {
    await writeFile(source + ".zst", zstdCompressSync(await readFile(source)));
    await unlink(source);
  }
  const turns = await read();
  const restored = [...turns.values()].flat();
  expect(restored.map(m => m.content)).toEqual(["原文 🎨", "分支"]);
  expect(new Set(restored.map(m => m.id)).size).toBe(2);
  expect(turns.get("first")?.[0]?.content).toBe("原文 🎨");
  expect(turns.get("second")?.[0]?.content).toBe("分支");
  const { records } = await scanSessionHistory(signal, home, {}, new Set(["codex"]));
  const entry = records.find(r => r.id === child);
  expect(entry?.messages.map(m => m.text)).toEqual(["原文 🎨", "分支"]);
  expect(entry?.lastTurnId).toBe("second");
});

it.each(["missing", "cross-account", "cycle", "offset", "ordinal", "truncated", "not paginated", "mismatched", "invalid id"] as const)(
  "refuses a broken ancestor instead of importing only the last segment (%s)", async kind => {
    if (kind === "cross-account") {
      const other = join(home, "other", "sessions");
      await mkdir(other, { recursive: true });
      await writeFile(join(other, name(parent)), prefix);
    }
    if (kind === "missing" || kind === "cross-account") await unlink(source);
    if (kind === "cycle") await writeChild({ thread_id: child });
    if (kind === "offset") await writeChild({ end_byte_offset: Buffer.byteLength(prefix) - 2 });
    if (kind === "ordinal") await writeChild({ end_ordinal_exclusive: 3 });
    if (kind === "truncated") await writeFile(source, prefix.slice(0, -2));
    if (kind === "not paginated") await writeFile(source, prefix.replace("paginated", "standalone"));
    if (kind === "mismatched") await writeFile(source, prefix.replace(parent, child));
    if (kind === "invalid id") await writeChild({ thread_id: "../other" });
    await expect(read()).rejects.toThrow();
    const result = await scanSessionHistory(signal, home, {}, new Set(["codex"]));
    expect(result.partial).toBe(true);
    expect(result.records.some(r => r.id === child)).toBe(false);
  },
);

it("retains archived ancestors and invalidates cached descendants after a prefix changes", async () => {
  const history = new SessionHistory((s, _h, _e, agents, cache, notify) =>
    scanSessionHistory(s, home, {}, agents, cache, notify));
  try {
    const { records } = await scanSessionHistory(signal, home, {}, new Set(["codex"]));
    const key = records.find(r => r.id === parent)!.entry.key;
    const fork = records.find(r => r.id === child)!.entry.key;
    await history.refresh({ signal }, ["codex"]);
    expect(history.details(key).actions).not.toContain("delete");
    await expect(history.perform(key, "delete", { signal })).rejects.toThrow();
    await writeFile(source, prefix.replace("原文", "新文"));
    await history.refresh({ signal }, ["codex"], true);
    expect(history.details(fork).firstPrompt).toBe("新文 🎨");
  } finally {
    history.close();
  }
});

it("ignores a logical fork parent on a self-contained copy", async () => {
  const header = metadata(child);
  await writeFile(branch, lines([{ ...header, payload: { ...header.payload, forked_from_id: parent } },
    text("second", "independent")]));
  expect([...(await read()).values()].flat().map(m => m.content)).toEqual(["independent"]);
});

it("does not duplicate inherited native tools when terminal history also includes them", async () => {
  const command = { type: "commandExecution", id: "job", command: "echo ok", status: "completed", exitCode: 0 };
  prefix = lines([metadata(parent), text("first", "Read"), {
    type: "event_msg", payload: { type: "item_completed", turn_id: "first", item: { ...command, aggregatedOutput: "ok" } },
  }]);
  await writeFile(source, prefix);
  await writeFile(branch, lines([metadata(child, base({ end_ordinal_exclusive: 3 }))], 3));
  const saved = (await read()).get("first");
  const merged = codexTurnMessages({
    id: "first", status: "completed",
    items: [{ type: "userMessage", id: "item", content: [{ type: "text", text: "Read" }] }, command],
  }, saved);
  expect(merged.flatMap(m => m.toolCalls ?? [])).toHaveLength(1);
  expect(merged.filter(m => m.role === "tool").map(m => m.content)).toEqual(["ok"]);
});

it("selects the reverted conversation by logical ID even if an older physical file is newer on disk", async () => {
  const revision = join(dirname(branch), name(parent + "_" + child));
  await unlink(branch);
  await writeFile(revision, lines([metadata(parent, base()), text("second", "new prompt")], 2));
  await appendFile(source, lines([text("third", "obsolete")], 2));
  const { records } = await scanSessionHistory(signal, home, {}, new Set(["codex"]));
  expect(records.map(record => record.path)).toEqual([revision]);
  expect(records[0]?.id).toBe(parent);
  expect(records[0]?.messages.map(m => m.text)).toEqual(["原文 🎨", "new prompt"]);
  expect((await readCodexHistory(revision, child, signal)).size).toBe(0);
});

it("rechecks references created after the last scan before deleting an archived source", async () => {
  await unlink(branch);
  const history = new SessionHistory((s, _h, _e, agents, cache, notify) =>
    scanSessionHistory(s, home, {}, agents, cache, notify));
  try {
    const key = (await scanSessionHistory(signal, home, {}, new Set(["codex"]))).records[0]!.entry.key;
    await history.refresh({ signal }, ["codex"]);
    expect(history.details(key).actions).toContain("delete");
    await writeChild();
    await expect(history.perform(key, "delete", { signal })).rejects.toThrow();
    expect(await readFile(source, "utf8")).toBe(prefix);
    await unlink(branch);
    await history.refresh({ signal }, ["codex"], true);
    await history.perform(key, "delete", { signal });
    await expect(readFile(source)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    history.close();
  }
});

it.each(["archived", "returned", "compressed", "hidden"])(
  "retains a parent for a %s fork even before the fork appears in the history list", async kind => {
    await unlink(branch);
    const history = new SessionHistory((s, _h, _e, agents, cache, notify) =>
      scanSessionHistory(s, home, {}, agents, cache, notify));
    try {
      const key = (await scanSessionHistory(signal, home, {}, new Set(["codex"]))).records[0]!.entry.key;
      await history.refresh({ signal }, ["codex"]);
      const target = join(dirname(source), name(child) + (kind === "compressed" ? ".zst" : ""));
      const header = { type: "session_meta", payload: {
        history_base: { thread_id: parent },
        ...(kind === "hidden" && { id: child, source: "internal" }),
      } };
      const body = JSON.stringify(header) + "\n";
      if (kind === "returned" || kind === "compressed") {
        await writeChild();
        await history.refresh({ signal }, ["codex"], true);
        await unlink(branch);
        await history.refresh({ signal }, ["codex"], true);
      }
      await writeFile(target, kind === "compressed" ? zstdCompressSync(Buffer.from(body)) : body);
      await expect(history.perform(key, "delete", { signal })).rejects.toThrow();
      expect(await readFile(source, "utf8")).toBe(prefix);
      await history.refresh({ signal }, ["codex"], true);
      expect(history.details(key).actions).not.toContain("delete");
      expect(history.page({ agents: ["codex"] }, { signal }).total).toBe(1);
      await unlink(target);
      await history.refresh({ signal }, ["codex"], true);
      expect(history.details(key).actions).toContain("delete");
    } finally {
      history.close();
    }
  },
);

it.each(["rewrite", "remove", "compress"])("rechecks a fork's ancestor before handoff (%s)", async change => {
  const history = new SessionHistory((s, _h, _e, agents, cache, notify) =>
    scanSessionHistory(s, home, {}, agents, cache, notify));
  try {
    const key = (await scanSessionHistory(signal, home, {}, new Set(["codex"]))).records.find(r => r.id === child)!.entry.key;
    const context = { signal, projectId: "project", chatSources: [] };
    await history.refresh(context, ["codex"]);
    if (change === "rewrite") await writeFile(source, prefix.replace("原文", "新文"));
    else {
      if (change === "compress") await writeFile(source + ".zst", zstdCompressSync(Buffer.from(prefix)));
      await unlink(source);
    }
    const request = history.perform(key, "handoff", context);
    if (change === "remove") await expect(request).rejects.toThrow();
    else expect((await request).conversation?.messages[0]?.text).toBe(change === "rewrite" ? "新文 🎨" : "原文 🎨");
  } finally {
    history.close();
  }
});

it("scopes hidden fork dependencies to their Codex home and parent", async () => {
  await unlink(branch);
  const other = join(home, "other");
  await mkdir(join(other, "archived_sessions"), { recursive: true });
  const header = (id: string) => JSON.stringify({
    type: "session_meta", payload: { history_base: { thread_id: id } },
  }) + "\n";
  await writeFile(join(other, "archived_sessions", name(child)), header(parent));
  await writeFile(branch, header(child));
  const history = new SessionHistory((s, _h, _e, agents, cache, notify) =>
    scanSessionHistory(s, home, { CODEX_HOME: other }, agents, cache, notify));
  try {
    await history.refresh({ signal }, ["codex"]);
    const key = history.page({ agents: ["codex"] }, { signal }).entries[0]!.key;
    expect(history.details(key).actions).toContain("delete");
    await writeFile(branch, header(parent.toUpperCase()));
    await history.refresh({ signal }, ["codex"], true);
    expect(history.details(key).actions).not.toContain("delete");
    await history.refresh({ signal }, ["claude"], true);
    expect(history.details(key).actions).not.toContain("delete");
    await unlink(branch);
    await history.refresh({ signal }, ["codex"], true);
    expect(history.details(key).actions).toContain("delete");
  } finally {
    history.close();
  }
});
