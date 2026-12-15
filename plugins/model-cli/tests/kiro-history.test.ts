import { appendFile, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

const id = "43dfae27-8528-4b9a-bda6-1443792c17e1";
const signal = new AbortController().signal;
let home: string, custom: string, root: string, meta: string;
const scan = () => scanSessionHistory(signal, home, { KIRO_HOME: custom }, new Set(["kiro"]));
const line = (kind: string, text: string) => JSON.stringify({ kind, data: { content: [{ kind: "text", data: text }] } });
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "kiro-"));
  custom = join(home, "test account");
  root = join(custom, "sessions", "cli");
  meta = join(root, id + ".json");
  await mkdir(root, { recursive: true });
  await writeFile(meta, JSON.stringify({ cwd: home, session_state: { rts_model_state: { model_info: { model_id: "auto" } } } }));
});
afterEach(async () => rm(home, { recursive: true, force: true, maxRetries: 4 }));

it("reads only the configured flat Kiro chat pairs and keeps tool output out of chat messages", async () => {
  const nested = join(root, "tasks");
  const other = join(home, ".kiro", "sessions", "cli");
  for (const path of [nested, other]) {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, id + ".json"), '{"title":"foreign"}');
  }
  await writeFile(meta.replace("17e1.json", "17e2.json"), JSON.stringify({ parent_session_id: id }));
  await writeFile(meta + "l", [
    line("Prompt", "你好 🐟"), line("ToolResults", "hidden"), "broken",
    JSON.stringify({ kind: "AssistantMessage", data: { content: [
      { kind: "toolUse", data: { name: "ignored" } }, { kind: "json", data: { ok: true } },
    ] } }),
  ].join("\r\n"));
  const { records, partial } = await scan();
  expect(partial).toBe(false);
  expect(records.map(r => [r.root, r.id, r.entry.model, r.messages])).toEqual([[root, id, "auto", [
    { role: "user", text: "你好 🐟" }, { role: "assistant", text: '{"ok":true}' },
  ]]]);
});

it("invalidates cached Kiro metadata when only its transcript appears, completes, or disappears", async () => {
  const history = new SessionHistory((s, _h, _e, agents, cache, notify) =>
    scanSessionHistory(s, home, { KIRO_HOME: custom }, agents, cache, notify));
  const context = { signal, workspacePath: home, projectId: "proj", chatSources: [{ agent: "kiro", root }],
    workspaces: [{ projectId: "proj", path: home, projectName: "Test" }] };
  try {
    await history.refresh(context, ["kiro"]);
    const key = (await scan()).records[0]!.entry.key;
    const details = () => history.details(key, context);
    expect(details().actions).not.toContain("resume");
    const answer = line("AssistantMessage", "done");
    await writeFile(meta + "l", line("Prompt", "input") + "\n" + answer.slice(0, -2));
    await history.refresh(context, ["kiro"], true);
    expect(details().firstPrompt).toBe("input");
    expect(details().entry.messageCount).toBe(1);
    await appendFile(meta + "l", answer.slice(-2));
    await history.refresh(context, ["kiro"], true);
    expect(details().entry.preview).toBe("done");
    expect(details().actions).toContain("resume-chat");
    expect((await history.perform(key, "resume", context)).launch).toMatchObject({
      executable: "kiro-cli", args: ["chat", "--resume-id", id], env: { KIRO_HOME: custom }, cwd: home,
    });
    expect((await history.perform(key, "open-log", context)).log).toContain(answer);
    await unlink(meta + "l");
    await history.refresh(context, ["kiro"], true);
    expect(details().actions).not.toContain("resume");
    expect(details().messages).toEqual([]);
  } finally {
    history.close();
  }
});

it("retains legacy inline messages but does not duplicate a paired transcript", async () => {
  await writeFile(meta, JSON.stringify({ messages: [{ role: "user", text: "legacy" }] }));
  expect((await scan()).records[0]?.entry.title).toBe("legacy");
  await writeFile(meta + "l", line("Prompt", "actual"));
  expect((await scan()).records[0]?.messages).toEqual([{ role: "user", text: "actual" }]);
});
