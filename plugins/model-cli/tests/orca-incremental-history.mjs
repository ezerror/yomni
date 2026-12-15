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
