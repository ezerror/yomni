import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scanSessionHistory } from "../src/session-history";
import { readCodexHistory } from "../src/protocols/codex-history-items";
import { sessionResume } from "../src/session-history-resume";

const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const signal = new AbortController().signal;
let home:string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(),"mixed-history-")); });
afterEach(async () => rm(home,{recursive:true,force:true,maxRetries:3}));
async function file(agent:string, name:string, rows:object[]) {
  const path = join(home,name);
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,rows.map(row=>JSON.stringify(row)).join("\n")+"\n");
  const result = await scanSessionHistory(signal,home,{},new Set([agent]));
  expect(result.partial).toBe(false);
  expect(result.records).toHaveLength(1);
  return result.records[0]!;
}

const response = (role:string, content:string) => ({type:"response_item",payload:{type:"message",role,content}});
const event = (role:string,message:string) => ({type:"event_msg",payload:{type:role+"_message",message}});

it.each([true,false])("retains mixed Codex formats across turns while collapsing paired mirrors (event first = %s)", async first => {
  const pair = [event("user","same"),response("user","same")];
  const record = await file("codex",".codex/sessions/rollout-"+id+".jsonl",[
    {type:"session_meta",payload:{id,cwd:home}},
    response("user","head"),response("assistant","early"),
    ...(first ? pair : pair.reverse()),event("agent","answer"),
    response("user","same"),event("user","same"),response("assistant","answer"),
    event("user","tail"),event("user","tail"),
    {type:"event_msg",payload:{type:"token_count",info:{},model:"initial"}},
    {type:"turn_context",payload:{model:"latest"}},
  ]);
  const expected = ["head","early","same","answer","same","answer","tail","tail"];
  expect(record.messages.map(m=>m.text)).toEqual(expected);
  const restored = [...(await readCodexHistory(record.path,id,signal)).values()].flat();
  expect(restored.map(m=>m.content)).toEqual(expected);
  expect(record.entry.model).toBe("latest");
});

it("retains repeated opposite representations from distinct Codex turns", async () => {
  const record = await file("codex",".codex/sessions/rollout-"+id+".jsonl",[
    {type:"session_meta",payload:{id}}, {type:"turn_context",payload:{turn_id:"one"}},response("user","again"),
    {type:"turn_context",payload:{turn_id:"two"}},event("user","again"),
  ]);
  expect(record.messages.map(m=>m.text)).toEqual(["again","again"]);
  const history = await readCodexHistory(record.path,id,signal);
  expect([...history.values()].flat().map(m=>m.content)).toEqual(["again","again"]);
});

it("keeps paginated Codex history independent of legacy shadow rows", async () => {
  const record = await file("codex",".codex/sessions/rollout-"+id+".jsonl",[
    {type:"session_meta",payload:{id,history_mode:"paginated",cwd:home}},
    response("user","old"), event("agent","old answer"),
    {type:"event_msg",payload:{type:"item_completed",turn_id:"t",item:{type:"UserMessage",id:"u",text:"new"}}},
    {type:"event_msg",payload:{type:"item_completed",turn_id:"t",item:{type:"AgentMessage",id:"a",text:"answer"}}},
  ]);
  expect(record.messages.map(m=>m.text)).toEqual(["new","answer"]);
  const history = await readCodexHistory(record.path,id,signal);
  expect([...history.values()].flat().map(m=>m.content)).toEqual(["new","answer"]);
});

it("uses the UUID at the end of a Cursor transcript when resuming", async () => {
  const record = await file("cursor",".cursor/projects/app/agent-transcripts/agent-transcripts-"+id+".jsonl",[
    {role:"user",message:{content:"question"},cwd:home},
  ]);
  expect(sessionResume(record)?.args).toEqual(["--resume",id]);
});

it.each(["events.jsonl", id+".jsonl"])("reads both Copilot layouts and the final model (%s)", async filename => {
  const record = await file("copilot",".copilot/session-state/"+(filename==="events.jsonl"?id+"/":"")+filename,[
    {type:"session.start",data:{context:{cwd:home}}},
    {type:"session.model_change",data:{newModel:"early"}},
    {type:"user.message",data:{content:"question",transformedContent:"injected"}},
    {type:"session.shutdown",data:{currentModel:"last"}},
  ]);
  expect(record.entry.model).toBe("last");
  expect(record.messages).toEqual([{role:"user",text:"question"}]);
  expect(sessionResume(record)?.args).toEqual(["--resume="+id]);
});

it("combines flat and nested Droid text and ignores tool rows", async () => {
  const record = await file("droid",".factory/sessions/project/"+id+".jsonl",[
    {type:"session_start",id,title:"task",cwd:home},
    {type:"message",role:"user",text:"question",message:{role:"user",content:"mirror"}},
    {type:"message",message:{role:"assistant",content:[{type:"text",text:"answer"}]}},
    {type:"message",role:"tool",text:"internal"},
  ]);
  expect(record.entry.title).toBe("task");
  expect(record.messages.map(m=>m.text)).toEqual(["question","answer"]);
});

it.each([["omp",".omp/agent"],["pi",".pi/agent"],["prime-agent",".prime/agent"],["openclaw",".openclaw/agents/main"]])(
  "keeps the last model, not the initial one for %s", async (agent,folder) => {
    const record = await file(agent!,folder+"/sessions/"+id+".jsonl",[
      {type:"session",id,cwd:home},
      {type:"model_change",modelId:"one"},{type:"model_change",model:"two"},
      {type:"message",message:{role:"user",content:"question"}},
      {type:"message",message:{role:"assistant",content:"answer",model:"three"}},
    ]);
    expect(record.entry.model).toBe("three");
  });
