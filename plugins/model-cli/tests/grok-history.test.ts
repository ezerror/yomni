import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

let home: string, account: string, root: string, dir: string, log: string;
const id = "2ae12329-b984-476f-a819-cb80760f3966";
const signal = new AbortController().signal;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "grok-"));
  account = join(home, "custom home");
  root = join(account, "sessions");
  dir = join(root, "project", id);
  log = join(dir, "chat_history.jsonl");
  await mkdir(dir, { recursive: true });
});
afterEach(async () => rm(home, {recursive:true, force:true, maxRetries:4}));

it.each([id, "same-title"])("reads Grok history without resuming an ambiguous title (%s)", async nativeId => {
  const history = new SessionHistory((s, _h, _e, agents, cache, notify) =>
    scanSessionHistory(s, home, { GROK_HOME: account }, agents, cache, notify));
  try {
    await writeFile(join(dir, "summary.json"), JSON.stringify({
      info: { id:nativeId, cwd:home }, current_model_id:"grok-test", generated_title:"Test",
    }));
    const context = { signal, projectId:"project", workspacePath:home,
      workspaces:[{projectId:"project", projectName:"Project", path:home}], chatSources:[{agent:"grok",root}] };
    await history.refresh(context, ["grok"]);
    const key = (await scanSessionHistory(signal, home, {GROK_HOME:account}, new Set(["grok"]))).records[0]!.entry.key;
    expect(history.details(key, context).actions).not.toContain("resume");
    await writeFile(log, [
      { type:"user", content:"<user_info>internal</user_info><git_status>data</git_status>" },
      { type:"user", synthetic_reason:"wake", content:"ignore" },
      { type:"user", content:[{type:"image",text:"image"},{type:"text",text:"<user_info>a</user_info><USER_QUERY>first</user_query>"}] },
      { type:"assistant", content:[{type:"text",text:"answer"}] },
      { type:"user", synthetic_reason:"interjection", content:"<user_query>next" },
    ].map(row => JSON.stringify(row)).join("\n"));
    await history.refresh(context, ["grok"], true);
    expect(history.details(key).messages.map(m=>m.text)).toEqual(["first","answer","next"]);
    await appendFile(log, '\n{"type":"assistant","content":"latest"}');
    await history.refresh(context, ["grok"], true);
    expect(history.details(key).entry.preview).toBe("latest");
    const actions = history.details(key, context).actions;
    if (nativeId === id) {
      expect(actions).toContain("resume-chat");
      expect((await history.perform(key, "resume", context)).launch).toMatchObject({
        executable:"grok", args:["--resume",id], env:{GROK_HOME:account},
      });
      expect((await history.perform(key, "fork-terminal", context)).launch?.args).toEqual(["--resume",id,"--fork-session"]);
    } else {
      expect(actions).not.toContain("resume");
      expect(actions).not.toContain("resume-chat");
      expect(actions).toContain("handoff");
    }
  } finally { history.close(); }
});
