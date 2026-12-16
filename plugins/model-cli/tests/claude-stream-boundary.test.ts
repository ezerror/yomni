import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { ClaudeRuntime } from "../src/protocols/claude-runtime";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive:true, force:true, maxRetries:4 });
});

async function fixture(mode: string) {
  const root = await mkdtemp(join(tmpdir(),"claude-block-"));
  roots.push(root);
  const workspace = join(root, "work");
  await mkdir(workspace);
  const file = join(root, "claude.cjs");
  vi.stubEnv("CLAUDE_CONFIG_DIR", root);
  await writeFile(file, String.raw`
    const { randomUUID: uuid } = require("node:crypto");
    const { mkdirSync, appendFileSync } = require("node:fs");
    const { join } = require("node:path");
    const mode = ${JSON.stringify(mode)};
    const projects = join(__dirname,"projects",process.cwd().replace(/[^a-z0-9]/gi,"-"));
    mkdirSync(projects,{recursive:true});
    const send = frame => console.log(JSON.stringify(frame));
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const input = JSON.parse(line);
      if (input.type === "control_request")
        return send({type:"control_response",response:{request_id:input.request_id,subtype:"success",response:{}}});
      if (input.type!=="user") return;
      const sessionId=input.session_id;
      const log=join(projects,sessionId+".jsonl");
      const id="msg_"+input.uuid;
      let parentUuid=null;
      function row(type,message,fields={}) {
        const item={type,sessionId,uuid:uuid(),parentUuid,message,...fields};
        appendFileSync(log,JSON.stringify(item)+"\n");
        parentUuid=item.uuid;
        return item.uuid;
      }
      const root = row("user",input.message,{uuid:mode==="other-input"?uuid():input.uuid});
      const stream=event=>send({type:"stream_event",session_id:sessionId,event});
      stream({type:"message_start",message:{id}});
      const blocks=[{type:"thinking",thinking:"inspect"},{type:"tool_use",name:"Read",id:"read"},{type:"text",text:"kept"}];
      let last;
      for(const [index,part] of blocks.entries()) {
        const message={role:"assistant",id,content:[part]};
        const fields=mode==="ordered"?{}:{apiBlockIndex:mode==="duplicate"&&index===1?2:index};
        if(mode==="sparse") fields.apiBlockIndex=index+3;
        if(index===2 && mode==="wrong-thread") fields.sessionId="foreign";
        if(index===2 && mode==="child") fields.isSidechain=true;
        if(index===2 && mode==="cycle") fields.parentUuid=fields.uuid=uuid();
        if(index===2 && mode==="bad-index") fields.apiBlockIndex="2";
        if(index===1 && mode==="other-user") row("user",{role:"user",content:"other"});
        last=row("assistant",message,fields);
        if(index===1) row("user",{role:"user",content:[{type:"tool_result",tool_use_id:"read"}]});
        const slot=mode==="missing"?index+1:mode==="sparse"?index+3:index;
        stream({type:"content_block_start",index:slot,content_block:part});
        stream({type:"content_block_stop",index:slot});
      }
      if(mode==="new-branch") {
        parentUuid=root;
        row("assistant",{role:"assistant",id:"msg_other",content:[blocks[2]]},{apiBlockIndex:0});
      }
      if(mode==="broken") appendFileSync(log,"{\n");
      if(mode==="trailing") row("assistant",{id,role:"assistant",content:[blocks[2]]},{uuid:"bad"});
      stream({type:"message_stop"});
      send({type:"assistant",session_id:sessionId,
        uuid:mode==="key"?"block:"+id+":2":mode==="wrong-key"?"block:"+id+":1":undefined,
        apiBlockIndex:mode==="wrong-slot"?1:undefined,
        message:{role:"assistant",model:"sonnet",id:mode==="foreign-reply"?"msg_other":id,content:[blocks[2]]}});
      send({type:"assistant",session_id:sessionId,parent_tool_use_id:"child",uuid:uuid(),
        message:{id,role:"assistant",content:[blocks[2]]}});
      appendFileSync(join(__dirname,"inputs.jsonl"),JSON.stringify({
        last,args:process.argv.slice(2),input:input.message.content,sessionId,
      })+"\n");
      send({type:"result",subtype:"success",session_id:sessionId,user_message_uuid:input.uuid});
    });
  `);
  let saved: ThreadBinding | undefined;
  const runtime = new ClaudeRuntime(file, {
    load: async () => saved,
    save: async (_, next) => { saved = structuredClone(next); },
    approve: async () => false,
  }, { profileId:"cli", model:"sonnet", reasoningEffort:"none" });
  const initial = { id:"one", role:"user" as const, content:"first", createdAt:"" };
  const execute = async (runId:string, messages:ModelRequest["messages"]) => {
    const events: string[]=[];
    for await (const event of runtime.run({
      sessionId:"chat" as ModelRequest["sessionId"], runId:runId as ModelRequest["runId"],
      workspacePath:workspace, messages, signal:AbortSignal.timeout(5000),tools:[],
    })) events.push(event.type);
    expect(events.at(-1)).toBe("completed");
    return saved;
  };
  const history=async()=> (await readFile(join(root,"inputs.jsonl"),"utf8")).trim().split("\n")
    .map(line=>JSON.parse(line));
  return {initial,execute,history};
}

it.each(["indexed","ordered","sparse","key"])(
  "uses the exact Claude transcript block for the next edited fork with %s rows",
  async mode => {
    const { initial, execute, history } = await fixture(mode);
    const first = await execute("r1",[initial]);
    const [native] = await history();
    expect(first?.claudeEntryId).toBe(native.last);
    const reply = { ...initial, role:"assistant" as const, content:"kept", id:"response", sourceRunId:"r1" as ModelRequest["runId"] };
    const previous = { ...initial, id:"old", content:"old" };
    await execute("r2",[initial,reply,previous]);
    await execute("r3",[initial,reply,{...previous,id:"revision",content:"edited",previousLinkIds:["old"]}]);
    const inputs=await history();
    expect(inputs).toHaveLength(3);
    expect(inputs[2].args).toEqual(expect.arrayContaining([
      "--fork-session","--resume="+native.sessionId,"--resume-session-at="+native.last,
    ]));
    expect(inputs[2].input).toBe("edited");
  }, 15000,
);
it.each(["other-input","missing","foreign-reply","wrong-thread","child","duplicate","new-branch","broken",
  "cycle","bad-index","other-user","trailing","wrong-key","wrong-slot"])(
  "declines to infer a Claude checkpoint across %s without discarding the completed reply",
  async mode => {
    const { initial, execute, history } = await fixture(mode);
    const binding=await execute("run",[initial]);
    expect(binding?.claudeEntryId).toBeUndefined();
    expect(binding?.pending).not.toBe(true);
    expect(await history()).toHaveLength(1);
  }, 10000,
);
