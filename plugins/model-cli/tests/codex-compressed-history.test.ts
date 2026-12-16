import { appendFile, mkdir, mkdtemp, readdir, rename, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readCodexHistory } from "../src/protocols/codex-history-items";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

vi.mock("node:fs/promises", { spy: true });

let home: string, root: string, path: string, history: SessionHistory;
const signal = new AbortController().signal;
const context = () => ({
  signal, projectId: "project", workspacePath: home,
  workspaces: [{ path: home, projectId: "project", projectName: "Project" }],
  chatSources: [{ agent: "codex", root }],
});
const scan = () => scanSessionHistory(signal, home, {}, new Set(["codex"]));
function rollout(id = "native", answer = "answer") {
  const event = (type: string, fields: object) => ({
    type: "event_msg", payload: { type, turn_id: "t1", ...fields },
  });
  return [
    { type: "session_meta", payload: { id, cwd: home } },
    { type: "turn_context", payload: { turn_id: "t1", model: "local" } },
    event("user_message", { message: "第一条消息" }),
    { type: "response_item", payload: {
      type: "function_call", call_id: "c1", name: "shell", arguments: JSON.stringify({ command: "echo ok" }),
    } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "ok" } },
    event("agent_message", { message: answer }),
    event("task_complete", { duration_ms: 1250 }),
  ].map(row => JSON.stringify(row)).join("\n") + "\n";
}
const compress = (value: string) => zstdCompressSync(Buffer.from(value));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "yomni-rollout-"));
  root = join(home, ".codex");
  path = join(root, "sessions", "2026", "07", "20", "rollout-native.jsonl");
  await mkdir(dirname(path), { recursive: true });
  history = new SessionHistory((s, _h, _e, agents, cache, onRecords) =>
    scanSessionHistory(s, home, { CODEX_HOME: join(home, "other-home") }, agents, cache, onRecords));
});
afterEach(async () => {
  vi.mocked(readdir).mockReset();
  history.close();
  await rm(home, { recursive: true, force: true });
});

it.each(["open-log","resume","resume-chat","copy-command"] as const)(
  "does not reuse a cached key for a replacement thread on %s",async action=>{
    await writeFile(path,rollout());
    await history.refresh(context(),["codex"]);
    const key=(await scan()).records[0]!.entry.key;
    await writeFile(path+".next",rollout("other","another conversation"));
    await rename(path+".next",path);
    await expect(history.perform(key,action,context())).rejects.toThrow();
  },
);

it.each(["replace","truncate","append"])("refreshes the same conversation before resume-chat after %s",async change=>{
  await writeFile(path,rollout("native","stale".repeat(50)));
  await history.refresh(context(),["codex"]);
  const key=(await scan()).records[0]!.entry.key;
  if(change==="append"){
    await appendFile(path,"\n"+JSON.stringify({type:"event_msg",payload:{type:"user_message",message:"current"}})+"\n");
  }else if(change==="replace"){
    await writeFile(path+".next",rollout("native","current"));
    await rename(path+".next",path);
  }else await writeFile(path,rollout("native","current"));
  const result=await history.perform(key,"resume-chat",context());
  expect(result.conversation?.messages.at(-1)?.text).toBe("current");
});

it("follows in-place compression and switches back to the active plain twin for the same chat", async () => {
  await writeFile(path, rollout());
  const key = (await scan()).records[0]!.entry.key;
  await history.refresh(context(), ["codex"]);
  await writeFile(path + ".zst", compress(rollout()));
  await unlink(path);
  const launch = await history.perform(key, "resume", context());
  expect(launch.launch).toMatchObject({ args: ["resume", "native"], env: { CODEX_HOME: root } });
  expect(launch.launchRecord?.path).toBe(path + ".zst");
  expect(await history.perform(key, "open-log", context())).toMatchObject({ log: rollout(), truncated: false });
  await writeFile(path, rollout("native", "live"));
  await utimes(path, 1000, 1000);
  const chat = await history.perform(key, "resume-chat", context());
  expect(chat.conversation?.path).toBe(path);
  expect(chat.conversation?.messages.at(-1)?.text).toBe("live");
  expect((await scan()).records.map(r => r.path)).toEqual([path]);
});

it("finds archived compressed history and restores its tool turn without expanding a large log preview", async () => {
  const archive = join(root, "archived_sessions", "rollout-native.jsonl.zst");
  await mkdir(dirname(archive));
  const text = rollout() + JSON.stringify({ type: "compacted", payload: {
    replacement_history: [{ type: "message", role: "user", content: [{ text: "a".repeat(16 * 1024 * 1024) }] }],
  } }) + "\n";
  await writeFile(archive, compress(text));
  const { records, partial } = await scan();
  expect(partial).toBe(false);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ path: archive, lastTurnId: "t1", entry: { preview: "answer", messageCount: 2 } });
  await history.refresh(context(), ["codex"]);
  const result = await history.perform(records[0]!.entry.key, "open-log", context());
  expect(result.truncated).toBe(true);
  expect(result.log === Buffer.from(text).subarray(0, 200_000).toString("utf8")).toBe(true);
  const turns = await readCodexHistory(archive, "native", signal);
  expect(turns.get("t1")?.map(m => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
  expect(turns.get("t1")?.[2]).toMatchObject({ content: "ok", outcome: "completed" });
  expect(turns.get("t1")?.at(-1)?.turnDurationMs).toBe(1250);
  expect((await readCodexHistory(archive, "unrelated", signal)).size).toBe(0);
});

it("matches the thread before using a compressed replacement, even when another home has that id", async () => {
  await writeFile(path, rollout());
  const key = (await scan()).records[0]!.entry.key;
  await history.refresh(context(), ["codex"]);
  await unlink(path);
  await writeFile(path + ".zst", compress(rollout("another")));
  const other = join(home, "other-home", "sessions");
  await mkdir(other, { recursive: true });
  await writeFile(join(other, "rollout-native.jsonl"), rollout("native", "unrelated"));
  await expect(history.perform(key, "resume-chat", context())).rejects.toThrow();
  expect((await readCodexHistory(path, "native", signal)).size).toBe(0);
  await writeFile(path + ".zst", compress(rollout()));
  expect((await readCodexHistory(path, "native", signal)).get("t1")?.at(-1)?.content).toBe("answer");
});

it("rejects a directory in place of a compressed rollout and keeps the original session key", async () => {
  await writeFile(path, rollout());
  const key = (await scan()).records[0]!.entry.key;
  await history.refresh(context(), ["codex"]);
  await unlink(path);
  await mkdir(path + ".zst");
  await expect(history.perform(key, "resume", context())).rejects.toThrow("Transcript is unavailable");
  await expect(readCodexHistory(path, "native", signal)).rejects.toThrow("Transcript is unavailable");
  expect(history.details(key).entry.key).toBe(key);
});

it.each([false,true])("keeps a large session discoverable but refuses an incomplete native import (zstd: %s)",async compressed=>{
  const target=compressed?path+".zst":path;
  const text=rollout()+JSON.stringify({type:"response_item",payload:{type:"function_call_output",output:"a".repeat(16*1024*1024)}})+"\n";
  await writeFile(target,compressed?compress(text):text);
  const result=await scan();
  expect(result.records.map(row=>row.id)).toEqual(["native"]);
  expect(result.records[0]?.entry.preview).toBe("answer");
  await expect(readCodexHistory(target,"native",signal)).rejects.toThrow(/byte limit/);
  await writeFile(target,compressed?compress(rollout()):rollout());
  expect((await readCodexHistory(target,"native",signal)).get("t1")?.at(-1)?.content).toBe("answer");
});

it("reports broken zstd as partial, preserving sibling records and never treating binary as JSONL", async () => {
  await writeFile(path + ".zst", "not a zstd frame");
  await writeFile(join(dirname(path), "rollout-ok.jsonl"), rollout("other"));
  const result = await scan();
  expect(result.records.map(r => r.id)).toEqual(["other"]);
  expect(result.partial).toBe(true);
  await expect(readCodexHistory(path + ".zst", "native", signal)).rejects.toThrow();
});

it("does not delete one archived twin and accidentally resurface the other", async () => {
  const archive = join(root, "archived_sessions", "rollout-native.jsonl");
  await mkdir(dirname(archive));
  await writeFile(archive, rollout());
  await history.refresh(context(), ["codex"]);
  const key = (await scan()).records[0]!.entry.key;
  expect(history.details(key).actions).toContain("delete");
  await writeFile(archive + ".zst", compress(rollout()));
  await expect(history.perform(key, "delete", context())).rejects.toThrow();
  await history.refresh(context(), ["codex"], true);
  expect(history.details(key).actions).not.toContain("delete");
  expect(await readdir(dirname(archive))).toHaveLength(2);
});

it("keeps quoted abort tags in a user request while ignoring the native abort notice", async () => {
  const text = "<turn_aborted>quoted example</turn_aborted>";
  const rows = [
    { type: "session_meta", payload: { id: "native", cwd: home } },
    { type: "turn_context", payload: { turn_id: "t1" } },
    ...[text, "<turn_aborted>\nThe user interrupted the previous turn on purpose.\n</turn_aborted>"]
      .map(value => ({ type: "response_item", payload: {
        type: "message", role: "user", content: [{ type: "input_text", text: value }],
      } })),
    { type: "event_msg", payload: { type: "turn_aborted", turn_id: "t1" } },
  ];
  await writeFile(path, rows.map(row => JSON.stringify(row)).join("\n"));
  expect((await scan()).records[0]?.messages).toEqual([{ role: "user", text }]);
  const turn = (await readCodexHistory(path, "native", signal)).get("t1")!;
  expect(turn).toHaveLength(2);
  expect(turn[0]?.content).toBe(text);
  expect(turn[1]?.runInterruption?.startMessageId).toBe(turn[0]?.id);
});

it("continues across an unreadable Codex year, including records waiting for their batch", async () => {
  const unavailable = join(root, "sessions", "2025");
  await mkdir(unavailable);
  await mkdir(join(root, "sessions", "2024"));
  await writeFile(path, rollout("recent"));
  await writeFile(join(root, "sessions", "2024", "rollout-old.jsonl"), rollout("old"));
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(readdir).mockImplementation((async (dir: string, options: any) => {
    if (dir === unavailable) throw Object.assign(new Error("unavailable"), { code: "EACCES" });
    return fs.readdir(dir, options);
  }) as typeof readdir);
  const result = await scan();
  expect(result.partial).toBe(true);
  expect(result.records.map(r => r.id).sort()).toEqual(["old", "recent"]);
});

it.each(["resume", "resume-chat", "fork-terminal", "handoff", "open-log", "copy-path"] as const)(
  "keeps the selected rollout across archive + compression and reactivation on %s", async action => {
    await writeFile(path, rollout());
    const key = (await scan()).records[0]!.entry.key;
    await history.refresh(context(), ["codex"]);
    const archive = join(root, "archived_sessions", "rollout-native.jsonl.zst");
    await mkdir(dirname(archive));
    for (const [target, from, answer] of [[archive, path, "archived"], [path, archive, "live"]] as const) {
      await unlink(from);
      const text = rollout("native", answer);
      await writeFile(target, target === path ? text : compress(text));
      const value = await history.perform(key, action, context());
      if (action === "copy-path") expect(value.text).toBe(target);
      else if (action === "open-log") expect(value.log).toBe(text);
      else if (action === "resume" || action === "fork-terminal") {
        expect(value.launchRecord?.path).toBe(target);
        expect(value.launch).toMatchObject({
          args: [action === "resume" ? "resume" : "fork", "native"], env: { CODEX_HOME: root },
        });
      } else {
        expect(value.conversation?.path).toBe(target);
        expect(value.conversation?.messages.at(-1)?.text).toBe(answer);
      }
      expect(history.details(key).entry.key).toBe(key);
    }
  },
);

it.each(["account", "renamed", "thread", "day", "removed"])(
  "does not substitute a different rollout after the original disappears (%s)", async change => {
    await writeFile(path, rollout());
    const key = (await scan()).records[0]!.entry.key;
    await history.refresh(context(), ["codex"]);
    await unlink(path);
    const folder = change === "day" ? join(root, "sessions", "2026", "07", "21") :
      join(change === "account" ? join(home, "other-home") : root, "archived_sessions");
    await mkdir(folder, { recursive: true });
    const file = join(folder, change === "renamed" ? "rollout-different.jsonl" : "rollout-native.jsonl");
    if (change !== "removed") await writeFile(file, rollout(change === "thread" ? "other" : "native", "wrong"));
    await expect(history.perform(key, "resume-chat", context())).rejects.toThrow();
    expect(history.page({agents:["codex"], text:"answer"}, context()).total).toBe(0);
  },
);

it("tracks the native filename and account when only the archive and a different home's plain copy remain", async () => {
  const id = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51";
  const filename = "rollout-2026-07-20T10-00-00-" + id + ".jsonl";
  const local = join(dirname(path), filename);
  await writeFile(local, rollout(id));
  const key = (await scan()).records[0]!.entry.key;
  await history.refresh(context(), ["codex"]);
  const archive = join(root, "archived_sessions", filename + ".zst");
  const other = join(home, "other-home", "sessions", "2026", "07", "20", filename);
  await mkdir(dirname(archive));
  await mkdir(dirname(other), { recursive: true });
  await unlink(local);
  await writeFile(archive, compress(rollout(id, "original account")));
  await writeFile(other, rollout(id, "wrong account"));
  const { conversation } = await history.perform(key, "resume-chat", context());
  expect(conversation?.path).toBe(archive);
  expect(conversation?.messages.at(-1)?.text).toBe("original account");
  expect((await readCodexHistory(conversation!.path, id, signal)).get("t1")?.at(-1)?.content).toBe("original account");
  expect(history.page({ agents: ["codex"] }, context()).total).toBe(2);
});
