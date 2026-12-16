import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiRequest, ToolContext } from "@yomni/contracts";
import { sessionHistoryPanel, type HistoryPanelView } from "../src/session-history-panel";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";
import { openCodeTranscriptReader } from "../src/opencode-transcript";

let home: string, db: DatabaseSync, data: string;
const signal = new AbortController().signal;
const scan = () => scanSessionHistory(signal, home, { XDG_DATA_HOME: data }, new Set(["opencode"]));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "open history "));
  data = join(home, "data");
  await mkdir(join(data, "opencode"), { recursive: true });
  db = new DatabaseSync(join(data, "opencode/opencode.db"));
  db.exec("PRAGMA journal_mode=WAL");
});
afterEach(async () => {
  db.close();
  await rm(home, { recursive: true, maxRetries: 3, force: true });
});

function legacy() {
  db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY);
    CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part(id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, time_updated INTEGER, data TEXT);
    INSERT INTO session VALUES ('ses-1'),('ses-2');`);
}
function add(index: number, body: unknown, sid = "ses-1") {
  db.prepare("INSERT INTO message VALUES(?,?,?,?,?)").run("m" + index, sid, index, index, '{"role":"user"}');
  db.prepare("INSERT INTO part VALUES(?,?,?,?,?)").run("p" + index, sid, "m" + index, index, JSON.stringify(body));
}
function modern() {
  db.exec(`CREATE TABLE session_v2(id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER,
    time_updated INTEGER, parent_id TEXT, time_archived INTEGER, model TEXT);
    CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER, type TEXT, data TEXT,
      time_created INTEGER, time_updated INTEGER);`);
  db.prepare("INSERT INTO session_v2 VALUES ('ses-1',?,'new',1700000000000,1700000000010,NULL,NULL,?)")
    .run(home, '{"modelID":"native-model"}');
  const write = db.prepare("INSERT INTO session_message VALUES(?, 'ses-1', ?, ?, ?, 1, 2)");
  write.run("b", 2, "assistant", JSON.stringify({ content: [
    { type: "text", text: "answer" }, { type: "tool", text: "secret" },
    { type: "text", text: "hidden", synthetic: true }, { type: "text", text: "more" },
  ] }));
  write.run("a", 1, "user", JSON.stringify({ text: '{"text":"literal"}' }));
  write.run("c", 3, "idle", '{"outcome":"interrupted"}');
  write.run("d", 4, "user", "broken");
}

it.each([
  { visible: [2,4,6], count: 6 }, { visible: [1,2,3,5], count: 5 }, { visible: [1,2,4], count: 4 },
])("preserves each visible message once across gaps ($count raw rows)", async ({ visible, count }) => {
  legacy();
  for (let i = 1; i <= count; i++) add(i, visible.includes(i) ? { type: "text", text: "msg-" + i } : { type: "step-start" });
  const result = await scan();
  expect(result.partial).toBe(false);
  expect(result.records[0]?.messages.map(m => m.text)).toEqual(visible.map(i => "msg-" + i));
});

it("preserves adjacent text but not malformed, oversized file, synthetic or cross-session parts", async () => {
  legacy();
  add(1, { type:"text", text:"see this" });
  add(2, { type:"text", text:"other" }, "ses-2");
  const write = db.prepare("INSERT INTO part VALUES(?, ?, 'm1', 5, ?)");
  write.run("file", "ses-1", JSON.stringify({ type:"file", url:"😀".repeat(600_000) }));
  write.run("foreign", "ses-2", '{"type":"text","text":"wrong"}');
  write.run("auto", "ses-1", '{"type":"text","text":"internal","synthetic":true}');
  write.run("invalid", "ses-1", "{");
  const { records } = await scan();
  expect(records.find(r => r.id === "ses-1")?.messages).toEqual([{role:"user",text:"see this"}]);
  expect(records.find(r => r.id === "ses-2")?.messages).toEqual([{role:"user",text:"other"}]);
});

it.each([false,true])("reads OpenCode 2 in sequence order without duplicating migrated sessions (mixed=$0)", async mixed => {
  if (mixed) {
    legacy();
    add(1, { type:"text", text:"obsolete" });
    add(2, { type:"text", text:"legacy" }, "ses-2");
  }
  modern();
  db.exec("INSERT INTO session_v2 VALUES ('archived',NULL,NULL,1,2,NULL,3,NULL)");
  const result = await scan();
  expect(result.partial).toBe(false);
  expect(result.records.map(r => r.id)).toEqual(mixed ? ["ses-1", "ses-2"] : ["ses-1"]);
  expect(result.records[0]?.entry).toMatchObject({ cwd:home, title:"new", model:"native-model" });
  expect(result.records[0]?.messages).toEqual([
    { role:"user", text:'{"text":"literal"}' }, { role:"assistant", text:"answer\nmore" },
  ]);
});

it("preserves older multipart order and literal JSON when the v2 migration is incomplete", async () => {
  db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part(id TEXT PRIMARY KEY, message_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE session_v2(id TEXT PRIMARY KEY);
    CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT);
    INSERT INTO session VALUES ('old',1700000000000,1700000000001);
    INSERT INTO message VALUES ('message','old',7,'{"role":"assistant"}');
    INSERT INTO part VALUES ('a','message',5,'{"type":"text","text":"second"}');`);
  const literal = '{"text":"first"}';
  db.prepare("INSERT INTO part VALUES ('b','message',4,?)").run(JSON.stringify({ type:"text", text:literal }));
  const result = await scan();
  expect(result.partial).toBe(false);
  expect(result.records[0]?.messages).toEqual([{ role:"assistant", text:literal + "\nsecond" }]);
});

it("uses a later part update for legacy activity even when the metadata timestamp is unchanged", async () => {
  legacy();
  add(1, { type: "text", text: "first" });
  add(2, { type: "text", text: "other" }, "ses-2");
  db.exec("ALTER TABLE session ADD COLUMN time_updated INTEGER; UPDATE session SET time_updated = 1;");
  db.exec("UPDATE part SET time_updated = 50 WHERE id = 'p1'; UPDATE part SET time_updated = 99 WHERE id = 'p2'");
  const result = await scan();
  expect(result.records.find(r => r.id === "ses-1")?.entry.updatedAt).toBe(new Date(50).toISOString());
  expect(result.records.find(r => r.id === "ses-2")?.entry.updatedAt).toBe(new Date(99).toISOString());
});

it("tracks elided OpenCode attachments separately from retained text and unrelated sessions", async () => {
  legacy();
  add(1, { type: "text", text: "normal text" });
  add(2, { type: "text", text: "other" }, "ses-2");
  db.prepare("INSERT INTO part VALUES ('large', 'ses-1', 'm1', 5, ?)").run(
    JSON.stringify({ type: "file", url: "😀".repeat(600_000) }),
  );
  const result = await scan();
  expect(result.records.find(r => r.id === "ses-1")?.messages).toEqual([{ role:"user", text:"normal text" }]);
  expect(result.records.find(r => r.id === "ses-1")).toMatchObject({ oversizedParts: 1 });
  expect(result.records.find(r => r.id === "ses-2")).not.toHaveProperty("oversizedParts");
  expect(result.partial).toBe(true);
});

it("retains all OpenCode messages when a preview splits a UTF-16 pair", async () => {
  modern();
  const text = "x".repeat(5_999) + "🌳 end";
  db.prepare("UPDATE session_message SET data=? WHERE id='a'").run(JSON.stringify({ text }));
  db.prepare("INSERT INTO session_message VALUES ('e','ses-1',5,'assistant',?,6,6)").run(JSON.stringify({ text }));
  const history = new SessionHistory((s, _home, _env, agents, cache, notify) =>
    scanSessionHistory(s, home, { XDG_DATA_HOME: data }, agents, cache, notify));
  try {
    const record = (await scan()).records[0]!;
    expect(record.messages.at(-1)?.text).toBe(text);
    await history.refresh({ signal }, ["opencode"]);
    const details = history.details(record.entry.key);
    expect(details.firstPromptShortened).toBe(true);
    expect(details.firstPrompt).toBe("x".repeat(5999));
    expect(details.messages[0]!.text).toBe(text);
    expect(details.messages.at(-1)).toEqual({ role: "assistant", text });
  } finally { history.close(); }
});

it("follows a selected OpenCode WAL gap, pages its replacement and appends once without a manual refresh", async () => {
  modern();
  db.exec("DELETE FROM session_message");
  const insert = db.prepare("INSERT INTO session_message VALUES (?, 'ses-1', ?, 'user', ?, ?, ?)");
  const write = (n: number) => insert.run("m-" + n, n, JSON.stringify({ text: "message " + n }), n, n);
  write(1);
  let scans = 0;
  const redraw = vi.fn();
  const background = new AbortController();
  const history = new SessionHistory((s, _home, _env, agents, cache, notify) => {
    scans++;
    return scanSessionHistory(s, home, { XDG_DATA_HOME: data }, agents, cache, notify);
  }, redraw);
  const panel = sessionHistoryPanel(history, {
    background: { signal: background.signal, invalidate: redraw },
    workspaces: async () => [], openWorkspace: async () => {}, reveal: async () => {},
    prepareTerminal: async () => { throw new Error("Reading history must not start a terminal"); },
  });
  const context = { signal, workspacePath: home, projectId: "p", sessionId: "s" } as ToolContext;
  const request = { id: panel.id, sessionId: "s", locale: "en", mountId: "main" } as PluginUiRequest;
  const act = (id: string, value: string) => panel.act!({ id, value }, context, request);
  const render = async () => (await panel.render(request, context)).data as HistoryPanelView;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await history.refresh(context, ["opencode"]);
    await act("query", JSON.stringify({ scope: "all", agents: ["opencode"] }));
    const key = (await render()).entries[0]!.key;
    await act("details", key);
    const first = (await render()).details!;
    expect(first.messages.map(m => m.text)).toEqual(["message 1"]);
    redraw.mockClear();
    db.exec("BEGIN");
    for (let n = 2; n <= 2501; n++) write(n);
    db.exec("COMMIT");
    const changed = async () => {
      await vi.advanceTimersByTimeAsync(1500);
      await vi.waitFor(() => expect(redraw).toHaveBeenCalledOnce());
      redraw.mockClear();
      return (await render()).details!;
    };
    const latest = await changed();
    expect(latest.window).toMatchObject({ start: 2493, end: 2501, total: 2501 });
    expect(latest.window!.version).not.toBe(first.window!.version);
    expect(latest.messages.map(m => m.text)).toEqual(Array.from({ length: 8 }, (_, i) => "message " + (2494 + i)));
    const page = (cursor: Record<string, number>) => act("message-page",
      JSON.stringify({ key, version: latest.window!.version, ...cursor }));
    await page({ before: latest.window!.start });
    const older = (await render()).details!;
    expect(older.window).toMatchObject({ start: 2485, end: 2493, total: 2501 });
    expect(older.messages.at(-1)?.text).toBe("message 2493");
    write(2502);
    await vi.advanceTimersByTimeAsync(3000);
    expect(redraw).not.toHaveBeenCalled();
    expect((await render()).details?.window).toEqual(older.window);
    await page({ after: older.window!.end });
    await render();
    const appended = await changed();
    expect(appended.window).toMatchObject({ start: 2494, end: 2502, total: 2502 });
    expect(appended.messages.map(m => m.text)).toEqual([...latest.messages.slice(1).map(m => m.text), "message 2502"]);
    expect(history.page({ scope: "all", text: "message 2502" }, context).entries[0]?.key).toBe(key);
    expect(scans).toBe(1);
    await act("close-details", "");
    write(2503);
    await vi.advanceTimersByTimeAsync(2500);
    expect(redraw).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await act("details", key);
    await render();
    expect((await changed()).messages.at(-1)?.text).toBe("message 2503");
    await panel.unmount!(request, context);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    background.abort();
    history.close();
    vi.useRealTimers();
  }
});

it("shares OpenCode tail observers, keeps older pages stable on append and stops at close", async () => {
  modern();
  db.exec("DELETE FROM session_message");
  const insert = db.prepare("INSERT INTO session_message VALUES (?, 'ses-1', ?, 'user', ?, ?, ?)");
  const write = (n: number) => insert.run("m-" + n, n, JSON.stringify({ text: "m" + n }), n, n);
  for (let n = 1; n <= 19; n++) write(n);
  const redraw = vi.fn();
  const history = new SessionHistory((s, _home, _env, agents, cache, notify) =>
    scanSessionHistory(s, home, { XDG_DATA_HOME: data }, agents, cache, notify), redraw);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await history.refresh({ signal }, ["opencode"]);
    const key = history.page({ scope: "all" }, { signal }).entries[0]!.key;
    const version = history.details(key).window.version;
    const previous = { version, before: 11 };
    const older = history.details(key, undefined, previous);
    expect(older.window).toMatchObject({ start: 3, end: 11 });
    const stopOne = history.followLatest(key)!;
    const stopTwo = history.followLatest(key)!;
    expect(vi.getTimerCount()).toBe(1);
    stopOne();
    stopOne();
    redraw.mockClear();
    db.exec("INSERT INTO session_v2 VALUES ('ses-2',NULL,'elsewhere',1,2,NULL,NULL,NULL)");
    await vi.advanceTimersByTimeAsync(1200);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    expect(redraw).not.toHaveBeenCalled();
    write(20);
    await vi.advanceTimersByTimeAsync(1500);
    await vi.waitFor(() => expect(redraw).toHaveBeenCalledOnce());
    expect(history.details(key).messages.at(-1)?.text).toBe("m20");
    expect(history.details(key, undefined, previous).messages).toEqual(older.messages);
    expect(history.details(key, undefined, { ...previous }).window.end).toBe(20);
    expect(() => history.promptChunk(key, version, 0)).toThrow();
    expect(history.page({ scope: "all" }, { signal }).entries).toHaveLength(1);
    // A rewrite, even at the same session ID, invalidates any saved older positions.
    db.exec("UPDATE session_message SET data = '{\"text\":\"different\"}' WHERE seq=5");
    await vi.advanceTimersByTimeAsync(1500);
    await vi.waitFor(() => expect(redraw).toHaveBeenCalledTimes(2));
    expect(history.details(key, undefined, previous).window.end).toBe(20);
    await history.refresh({ signal }, ["opencode"], true);
    expect(history.page({ scope: "all" }, { signal }).entries).toHaveLength(2);
    history.close();
    stopTwo();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    history.close();
    vi.useRealTimers();
  }
});

it("recovers a 2500-message OpenCode 2 WAL gap and accepts the following append without duplicating history", async () => {
  modern();
  db.exec("DELETE FROM session_message");
  const insert = db.prepare("INSERT INTO session_message VALUES (?, 'ses-1', ?, 'user', ?, ?, ?)");
  const write = (n: number) => insert.run("msg-" + n, n, JSON.stringify({ text: "message " + n }), n, n);
  write(1);
  const history = new SessionHistory((s, _home, _env, agents, cache, notify) =>
    scanSessionHistory(s, home, { XDG_DATA_HOME: data }, agents, cache, notify));
  const context = { signal, projectId: "p", chatSources: [{ agent: "opencode", root: join(data, "opencode") }] };
  try {
    const key = (await scan()).records[0]!.entry.key;
    for (const end of [1, 2501, 2502]) {
      if (end === 2501) {
        db.exec("BEGIN");
        for (let n = 2; n <= 2501; n++) write(n);
        db.exec("COMMIT");
      } else if (end === 2502) write(2502);
      await history.refresh(context, ["opencode"], true);
      const details = history.details(key, context);
      expect(details.entry.messageCount).toBe(end);
      expect(details.messages.at(-1)?.text).toBe("message " + end);
      const record = (await history.perform(key, "handoff", context)).conversation!;
      expect(record.messages.map(m => m.text)).toEqual(Array.from({ length: end }, (_, i) => "message " + (i + 1)));
    }
  } finally { history.close(); }
});

it.each([1, 2, 9, 128])("follows OpenCode cursors across invisible rows, new writes and ties with limit %d", limit => {
  legacy();
  const session = "ses-1";
  for (let id = 1; id <= 38; id++) {
    add(id, id % 3 === 0 ? { type: "text", text: "line " + id } : { type: "reasoning", text: "hidden" });
  }
  db.exec("UPDATE message SET time_created = CAST(time_created/3 AS integer)");
  const reader = openCodeTranscriptReader(db);
  const expected = db.prepare("SELECT id FROM message WHERE CAST(substr(id,2) AS INTEGER)%3=0 ORDER BY time_created,id")
    .all().map(r => r.id);
  const ids: string[] = [];
  let before: number | undefined;
  for (let n = 0; n < 50; n++) {
    const pages = reader.pages(session, limit, signal, before);
    const next = pages.next();
    pages.return(undefined);
    if (next.done) throw new Error("Expected a history page");
    const page = next.value;
    expect(page.rows.length).toBeLessThanOrEqual(limit);
    ids.unshift(...page.rows.map(r => r.id));
    if (!page.hasMore) break;
    expect(page.beforeMessageRowId).not.toBe(before);
    before = page.beforeMessageRowId;
    if (n === 0) add(61, { type: "text", text: "new" });
  }
  expect(ids).toEqual(expected);
});

it("bounds multi-message pages by UTF-8 size without losing a single long text or splitting related omissions", () => {
  legacy();
  const text = "界".repeat(360_000);
  for (let i = 1; i <= 5; i++) add(i, { type: "text", text: i + text });
  db.prepare("INSERT INTO part VALUES ('file','ses-1','m2',5,?)").run(JSON.stringify({ type:"file", url:text.repeat(2) }));
  const reader = openCodeTranscriptReader(db);
  const pages = [...reader.pages("ses-1", 128, signal)];
  expect(pages.map(p => p.rows.map(r => r.id))).toEqual([["m5"], ["m4"], ["m3"], ["m2", "m2:omission"], ["m1"]]);
  expect(pages[3]!.rows[0]).toMatchObject({ role: "user", text:"2" + text });
  expect(pages[3]!.rows[1]).toMatchObject({ role: "system", presentation: "history-item-too-large", count:1 });
  expect(pages[4]!.hasMore).toBe(false);
  expect(() => reader.pages("ses-1", 0, signal).next()).toThrow(/size/);
  expect(() => reader.pages("ses-1", 2, signal, 123).next()).toThrow(/Refresh/);
});

it("stops paging when a scan is interrupted and does not leave SQLite statements busy", () => {
  legacy();
  for (let n = 1; n <= 10; n++) add(n, { type:"text", text:"m" + n });
  const controller = new AbortController();
  const reader = openCodeTranscriptReader(db);
  const pages = reader.pages("ses-1", 2, controller.signal);
  expect(pages.next().value).toMatchObject({ hasMore: true });
  controller.abort(new Error("cancelled"));
  expect(() => pages.next()).toThrow("cancelled");
  expect([...reader.pages("ses-1", 10)].flatMap(p => p.rows)).toHaveLength(10);
});

it("keeps OpenCode 2 text on both sides of an oversized attachment and ignores malformed blocks", async () => {
  modern();
  const body = JSON.stringify({ text: "fallback", content: [
    null, "wrong type", { type:"text", text:"before" },
    { type:"file", url:"🌲".repeat(600_000) },
    { type:"text", text:"hidden", synthetic:true }, { type:"text", text:"after" },
  ] });
  db.prepare("INSERT INTO session_message VALUES ('e','ses-1',5,'assistant',?,6,6)").run(body);
  const result = await scan();
  expect(result.records[0]?.messages.at(-1)).toEqual({ role: "assistant", text: "before\nafter" });
  expect(result.records[0]).toMatchObject({ oversizedParts: 1 });
  expect(result.partial).toBe(true);
});

it("reads an older WITHOUT ROWID transcript in chronological order", async () => {
  db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY);
    CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT) WITHOUT ROWID;
    CREATE TABLE part(id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, time_updated INTEGER, data TEXT) WITHOUT ROWID;
    INSERT INTO session VALUES ('ses-1');`);
  for (const n of [3, 1, 2]) add(n, { type:"text", text:String(n) });
  const result = await scan();
  expect(result.records[0]?.messages.map(m => m.text)).toEqual(["1", "2", "3"]);
  expect(result.partial).toBe(false);
});

it("refreshes a changed conversation from WAL and resumes in its original data directory", async () => {
  modern();
  const history = new SessionHistory((s, _home, _env, agents, cache, notify) =>
    scanSessionHistory(s, home, { XDG_DATA_HOME:data }, agents, cache, notify));
  const context = { signal, projectId:"current", workspacePath:home,
    workspaces:[{projectId:"current", projectName:"Current", path:home}],
    chatSources:[{agent:"opencode",root:join(data, "opencode")}] };
  try {
    const key = (await scan()).records[0]!.entry.key;
    await history.refresh(context, ["opencode"]);
    expect(history.details(key, context).actions).toContain("resume-chat");
    db.exec(`INSERT INTO session_message VALUES ('e','ses-1',5,'assistant','{"text":"latest"}',6,6)`);
    await history.refresh(context, ["opencode"], true);
    expect(history.details(key).entry.preview).toBe("latest");
    expect((await history.perform(key, "resume", context)).launch).toMatchObject({
      executable:"opencode", args:["--session","ses-1"], env:{XDG_DATA_HOME:data},
    });
  } finally {
    history.close();
  }
});
