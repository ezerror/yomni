import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { stat } from "node:fs/promises";
import { SessionHistory } from "../src/session-history-service";
import { scanSessionHistory } from "../src/session-history";

let home: string, history: SessionHistory;
const id = "2ae12329-b984-476f-a819-cb80760f3966";
const signal = new AbortController().signal;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "paired cli "));
  history = new SessionHistory((s, _h, _e, agents, cache, preview) =>
    scanSessionHistory(s, home, {}, agents, cache, preview),
  );
});
afterEach(async () => {
  history.close();
  await rm(home, { recursive: true, force: true, maxRetries: 4 });
});

const agents = ["cline", "rovo", "kiro", "grok"] as const;
type Agent = (typeof agents)[number];
it("refreshes Hermes before chat resume when the only new data is in the SQLite WAL", async () => {
  const account = join(home, ".hermes");
  await mkdir(account);
  const path = join(account, "state.db");
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE sessions(id TEXT,started_at INT,cwd TEXT); CREATE TABLE messages(id INT,session_id TEXT,role TEXT,content TEXT,timestamp INT);",
    );
    db.prepare("INSERT INTO sessions VALUES('original',1234567890,?)").run(
      home,
    );
    db.exec(
      "INSERT INTO messages VALUES(1,'original','user','initial',1); PRAGMA wal_checkpoint(TRUNCATE)",
    );
    const context = {
      signal,
      projectId: "p",
      workspacePath: home,
      workspaces: [{ path: home, projectId: "p", projectName: "test" }],
      chatSources: [{ agent: "hermes", root: account }],
    };
    const row = (await history.query({ agents: ["hermes"] }, context))
      .entries[0]!;
    expect(row.messageCount).toBe(1);
    const previous = await stat(path);
    db.exec(
      "INSERT INTO messages VALUES(2,'original','assistant','new response',2)",
    );
    expect((await stat(path)).mtimeMs).toBe(previous.mtimeMs);
    expect((await stat(path + "-wal")).size).toBeGreaterThan(0);
    const opened = await history.perform(row.key, "resume-chat", context);
    expect(opened.conversation?.messages.at(-1)).toEqual({
      role: "assistant",
      text: "new response",
    });
  } finally {
    db.close();
  }
});
it("does not interpret an object named items as a Cline message array", async () => {
  const f = await prepare("cline");
  await writeFile(
    f.log,
    JSON.stringify({ messages: { items: [{ role: "user", text: "wrong" }] } }),
  );
  expect((await f.page()).entries[0]?.preview).toBe("metadata only");
});
async function prepare(agent: Agent) {
  const root = join(
    home,
    {
      cline: ".cline/data/sessions",
      rovo: ".rovodev/sessions",
      kiro: ".kiro/sessions/cli",
      grok: ".grok/sessions",
    }[agent],
  );
  const dir = agent === "kiro" ? root : join(root, id);
  await mkdir(dir, { recursive: true });
  const meta = join(
    dir,
    {
      cline: id + ".json",
      rovo: "metadata.json",
      kiro: id + ".json",
      grok: "summary.json",
    }[agent],
  );
  const log = join(
    dir,
    {
      cline: id + ".messages.json",
      rovo: "session_context.json",
      kiro: id + ".jsonl",
      grok: "chat_history.jsonl",
    }[agent],
  );
  await writeFile(
    meta,
    JSON.stringify(
      {
        cline: {
          session_id: id,
          prompt: "metadata only",
          workspace_root: home,
          started_at: "2026-01-01T00:00:00Z",
        },
        rovo: { name: "Search", workspace_path: home },
        kiro: { cwd: home },
        grok: { info: { id, cwd: home } },
      }[agent],
    ),
  );
  const write = async (text: string) =>
    writeFile(
      log,
      {
        cline: JSON.stringify({
          messages: [
            { role: "user", content: [{ type: "text", text: "user prompt" }] },
            { role: "tool", content: "hidden" },
            {
              role: "assistant",
              content: text,
              modelInfo: { id: "provider/model" },
            },
          ],
          updated_at: "2026-01-02T12:00:00Z",
        }),
        rovo: JSON.stringify({
          message_history: [
            {
              kind: "request",
              parts: [
                { part_kind: "user-prompt", content: "user prompt" },
                { part_kind: "tool-return", text: "hidden" },
              ],
            },
            {
              kind: "response",
              parts: [
                { part_kind: "text", text },
                { part_kind: "tool-call", content: "hidden" },
              ],
            },
          ],
        }),
        kiro:
          JSON.stringify({
            kind: "Prompt",
            data: { content: [{ kind: "text", data: text }] },
          }) + "\n",
        grok: JSON.stringify({ type: "user", content: text }) + "\n",
      }[agent],
    );
  const context = {
    signal,
    projectId: "p",
    workspacePath: home,
    workspaces: [{ path: home, projectId: "p", projectName: "test" }],
    chatSources: [{ agent, root }],
  };
  const page = (force = false) =>
    history.query({ agents: [agent] }, context, force);
  return { log, meta, write, page, context };
}

it.each(agents)(
  "uses changed %s messages when opening history even if metadata is unchanged",
  async (agent) => {
    const f = await prepare(agent);
    await f.write("original");
    const key = (await f.page()).entries[0]!.key;
    await f.write("replacement text");
    const action = await history.perform(
      key,
      agent === "rovo" ? "handoff" : "resume-chat",
      f.context,
    );
    expect(action.conversation?.messages.at(-1)?.text).toBe("replacement text");
    expect(history.page({ text: "original" }, f.context).total).toBe(0);
    expect(history.page({ text: "replacement" }, f.context).total).toBe(1);
  },
);

it.each(agents)(
  "detects the arrival and removal of the %s companion file before opening a log",
  async (agent) => {
    const f = await prepare(agent);
    const key = (await f.page()).entries[0]!.key;
    await f.write("a new message");
    expect((await history.perform(key, "open-log", f.context)).log).toContain(
      "a new message",
    );
    expect((await history.perform(key, "reveal-log", f.context)).reveal).toBe(
      f.log,
    );
    await unlink(f.log);
    expect((await history.perform(key, "reveal-log", f.context)).reveal).toBe(
      f.meta,
    );
    expect(history.page({ text: "new message" }, f.context).total).toBe(0);
  },
);

it.each(["cline", "rovo"] as const)(
  "imports only the dialog from %s and preserves the native workspace",
  async (agent) => {
    const f = await prepare(agent);
    await f.write("reply");
    const row = (await f.page()).entries[0]!;
    expect(row).toMatchObject({ cwd: home, preview: "reply", messageCount: 2 });
    expect(history.details(row.key).messages).toEqual([
      { role: "user", text: "user prompt" },
      { role: "assistant", text: "reply" },
    ]);
    if (agent === "cline")
      expect(row).toMatchObject({
        model: "provider/model",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T12:00:00.000Z",
      });
  },
);

it("keeps both Rovo messages and typed history when present", async () => {
  const f = await prepare("rovo");
  await writeFile(
    f.log,
    JSON.stringify({
      messages: [{ role: "user", content: "direct" }],
      message_history: [
        {
          role: "assistant",
          parts: [
            { part_kind: "text", content: "one" },
            { part_kind: "text", text: "two" },
          ],
        },
      ],
    }),
  );
  const row = (await f.page()).entries[0]!;
  expect(history.details(row.key).messages.map((m) => m.text)).toEqual([
    "direct",
    "one\ntwo",
  ]);
});
it("rolls an incomplete Cline document back to the summary until the file is complete", async () => {
  const f = await prepare("cline");
  await writeFile(
    f.log,
    '{"messages":[{"role":"user","content":"incomplete"},',
  );
  const row = (await f.page()).entries[0]!;
  expect(history.details(row.key).messages.map((m) => m.text)).toEqual([
    "metadata only",
  ]);
  await f.write("finished");
  expect((await f.page(true)).entries[0]!.preview).toBe("finished");
});
it("streams a Cline document past large unrelated data and takes the last duplicate message array", async () => {
  const f = await prepare("cline");
  await writeFile(
    f.log,
    '{"messages":[{"role":"user","content":"wrong"}],"payload":"' +
      "x".repeat(17 * 1024 * 1024) +
      '","messages":[{"role":"user","content":"继续 👋"}]}',
  );
  const row = (await f.page()).entries[0]!;
  expect(history.details(row.key).messages.map((m) => m.text)).toEqual([
    "继续 👋",
  ]);
});
