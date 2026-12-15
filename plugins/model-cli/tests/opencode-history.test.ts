import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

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
