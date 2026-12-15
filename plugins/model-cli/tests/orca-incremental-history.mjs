import assert from "node:assert/strict";
import { appendFile, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const base = "/src/main/ai-vault/";
const locations = {
  codex:".codex/sessions/2026/05/01", cursor:".cursor/projects/repo/agent-transcripts",
  copilot:".copilot/session-state", droid:".factory/sessions/repo",
  openclaw:".openclaw/agents/main/sessions", pi:".pi/agent/sessions/repo",
  omp:".omp/agent/sessions/repo", "prime-agent":".prime/agent/sessions",
  antigravity:".gemini/antigravity-cli/brain",
};

async function parser(upstream, agent) {
  if (["pi","openclaw","omp","prime-agent"].includes(agent)) {
    const {parseMessageGraphSessionFile} = await upstream.import(base + "scanners/session-scanner-graph-parsers.ts");
    return (file, sink) => parseMessageGraphSessionFile(agent,file,process.platform,sink);
  }
  const module = await upstream.import(base + "scanners/" + agent + "/session-scanner-" + agent + "-parser.ts");
  if (agent === "codex") return (file, sink) => module.parseCodexSessionFile(file,process.platform,null,undefined,sink);
  const name = agent[0].toUpperCase() + agent.slice(1);
  return (file, sink) => module["parse" + name + "SessionFile"](file,process.platform,sink);
}

export async function compareKimiHistory(upstream, local, home) {
  const { scanSessionHistory } = await local.import("/src/session-history.ts");
  const { parseKimiSessionFile } = await upstream.import(base + "scanners/kimi/session-scanner-kimi-parser.ts");
  const root = join(home, ".kimi-code");
  const folder = join(root, "sessions", "project", "session_sample");
  const path = join(folder, "state.json");
  const index = join(root, "session_index.jsonl");
  const wire = join(folder, "agents", "main", "wire.jsonl");
  const second = join(folder, "agents", "second", "wire.jsonl");
  const line = value => JSON.stringify(value) + "\n";
  const input = (content, kind = "user") => line({
    type: "context.append_message", message: { role: "user", origin: { kind }, content },
  });
  const event = event => line({ type: "context.append_loop_event", event });
  const part = text => event({ type: "content.part", part: { type: "text", text } });
  await mkdir(dirname(wire), { recursive: true });
  await mkdir(dirname(second), { recursive: true });
  const state = { title: "sample", createdAt: 1730000000000, updatedAt: 1760000000000 };
  await writeFile(path, JSON.stringify(state));
  await writeFile(index, line({ sessionId: "session_sample", workDir: home }));
  await writeFile(second, input("alternate"));
  const counts = [];
  for (const change of [
    async () => {},
    () => writeFile(wire, line({ type: "config.update", modelAlias: "model" }) +
      input("ignore", "reminder") + input([{ type: "text", text: "你好" }]) + part("hi ") + part("there")),
    () => appendFile(wire, event({ type: "step.end" }) + input("more") + part("reply") +
      line({ type: "usage.record", model: "active" })),
    () => writeFile(wire, input("restart")),
    () => appendFile(index, line({ sessionId: "session_sample", workDir: join(home, "next") })),
    () => writeFile(path, JSON.stringify({ ...state, agents: { second: { type: "main" } } })),
  ]) {
    await change();
    const { size, mtimeMs, mtime } = await stat(path);
    const dialog = [];
    const ref = await parseKimiSessionFile({ path, size, mtimeMs, modifiedAt: mtime.toISOString() },
      process.platform, { active: true, push: ({ role, text }) => dialog.push({ role, text }) });
    const actual = await scanSessionHistory(new AbortController().signal, home, {}, new Set(["kimi"]));
    assert.equal(actual.partial, false);
    assert.equal(actual.records.length, 1);
    const [row] = actual.records;
    assert.deepEqual([row.id, row.entry.cwd, row.entry.model ?? null, row.entry.messageCount, row.messages],
      [ref.sessionId, ref.cwd, ref.model ?? null, ref.messageCount, dialog], "kimi stage " + counts.length);
    counts.push(dialog.length);
  }
  return counts;
}

export async function comparePairedHistory(upstream,local,home) {
  const {scanSessionHistory}=await local.import("/src/session-history.ts");
  const {parseClineSessionFile}=await upstream.import(base+"scanners/cline/session-scanner-cline-parser.ts");
  const {parseRovoSessionFile}=await upstream.import(base+"scanners/session-scanner-graph-parsers.ts");
  const counts={};
  for(const agent of ["cline","rovo"]){
    const cline=agent==="cline";
    const read=cline?parseClineSessionFile:parseRovoSessionFile;
    const dir=join(home,cline?".cline/data/sessions":".rovodev/sessions","id");
    await mkdir(dir,{recursive:true});
    const path=join(dir,cline?"id.json":"metadata.json");
    const log=join(dir,cline?"id.messages.json":"session_context.json");
    await writeFile(path,JSON.stringify(cline?{workspace_root:home,session_id:"id"}:{workspacePath:home}));
    const info=await stat(path);
    counts[agent]=[];
    const messages=[{role:"user",content:"你好"},{role:"assistant",content:"reply",modelInfo:{id:"vendor/m"}}];
    const history=[{kind:"request",parts:[{part_kind:"user-prompt",content:"next"},{part_kind:"tool-return",content:"skip"}]},
      {kind:"response",parts:[{part_kind:"text",text:"answer"}]}];
    for(const sample of [{messages},{messages:[messages[0]]},cline?
      {messages:[...messages,{role:"tool",content:"ignore"}]}:{message_history:history},
      cline?{messages:[{role:"user",content:[{type:"text",text:"multipart"}]}]}:{messages,message_history:history}]){
      await writeFile(log,JSON.stringify(sample));
      const dialog=[];
      const ref=await read({path,size:info.size,mtimeMs:info.mtimeMs,modifiedAt:info.mtime.toISOString()},process.platform,
        {active:true,push:({role,text})=>dialog.push({role,text})});
      const actual=await scanSessionHistory(new AbortController().signal,home,{},new Set([agent]));
      assert.equal(actual.partial,false);
      assert.equal(actual.records.length,1);
      const row=actual.records[0];
      assert.deepEqual([row.id,row.entry.cwd,row.entry.model??null,row.entry.messageCount,row.messages],
        [ref.sessionId,ref.cwd,ref.model??null,ref.messageCount,dialog],agent+" "+JSON.stringify(sample));
      counts[agent].push(dialog.length);
    }
  }
  return counts;
}
export async function compareIncrementalHistory(upstream, local, home) {
  const {allIncrementalAgentFixtures} = await upstream.import(base + "scanner-fixtures/session-scanner-incremental-fixtures.ts");
  const {scanSessionHistory} = await local.import("/src/session-history.ts");
  const {readCodexHistory} = await local.import("/src/protocols/codex-history-items.ts");
  const counts = {};
  const failures = [];
  const entries = new Map();
  const cache = {
    read:key=>entries.get(key), write:(key,fingerprint,records)=>entries.set(key,{fingerprint,records}),
    prune:()=>{},
  };
  for (const fixture of allIncrementalAgentFixtures()) {
    const {agent,fileName} = fixture;
    const read = await parser(upstream,agent);
    const path = join(home,locations[agent],fileName);
    await mkdir(dirname(path),{recursive:true});
    counts[agent] = [];
    for (const stage of ["seedLines","appendLines","truncatedLines"]) {
      const write = stage === "appendLines" ? appendFile : writeFile;
      await write(path, fixture[stage].join("\n") + "\n");
      const {mtime,mtimeMs,size} = await stat(path);
      const messages = [];
      const expected = await read({path,mtimeMs,modifiedAt:mtime.toISOString(),size},
        {active:true,push:({role,text})=>messages.push({role,text})});
      const result = await scanSessionHistory(new AbortController().signal,home,{},new Set([agent]),cache);
      assert.equal(result.partial,false);
      const row = result.records[0];
      const actual = row && {id:row.id,messages:row.messages,count:row.entry.messageCount,
        model:row.entry.model ?? null,cwd:row.entry.cwd ?? null,branch:row.entry.branch ?? null};
      const target = expected && {id:expected.sessionId,messages,count:expected.messageCount,
        model:expected.model ?? null,cwd:expected.cwd ?? null,branch:expected.branch ?? null};
      try {
        assert.equal(result.records.length,expected ? 1 : 0);
        assert.deepEqual(actual,target);
      } catch {
        failures.push({agent,stage,actual,target});
      }
      if (agent === "codex" && row) {
        const full = await readCodexHistory(row.path,row.id,new AbortController().signal);
        assert.deepEqual([...full.values()].flat().map(({role,content})=>({role,text:content})),messages,stage);
      }
      counts[agent].push(messages.length);
    }
  }
  if (failures.length) throw new Error(JSON.stringify(failures));
  assert.deepEqual(counts,{
    codex:[2,4,1], cursor:[2,4,1], copilot:[2,4,0], droid:[1,2,0], openclaw:[1,2,0],
    pi:[1,2,0], omp:[1,2,0], "prime-agent":[1,2,0], antigravity:[2,3,1],
  });
  return counts;
}
