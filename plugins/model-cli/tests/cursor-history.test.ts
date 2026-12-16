import { mkdir, mkdtemp, rm, writeFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { PluginUiRequest, ToolContext } from "@yomni/contracts";
import { sessionHistoryPanel, type HistoryPanelView } from "../src/session-history-panel";
import { ModelCliOwner } from "../src/owner";
import { ConnectionStore } from "../src/connection-store";
import { SessionHistory } from "../src/session-history-service";
import { scanSessionHistory } from "../src/session-history";
import { sessionResume } from "../src/session-history-resume";

let root:string;
const id="6f1c2a54-0d4e-4c55-9a7e-2b8f0c1d3e4a";
const signal=new AbortController().signal;
beforeEach(async()=>{
  root=await mkdtemp(join(tmpdir(),"cursor-history-"));
  vi.stubEnv("CURSOR_CONFIG_DIR",join(root,".cursor"));
});
afterEach(async()=>{
  vi.unstubAllEnvs();
  await rm(root,{recursive:true,force:true,maxRetries:4});
});
async function fixture() {
  const store=new ConnectionStore(root);
  const {id:profileId}=await store.save({adapterId:"cursor",authentication:"cli",enabled:true,
    executable:"cursor-agent",name:"Cursor",models:["default"]});
  const configDir=join(root,".cursor");
  const binding={threadId:id,lastMessageId:"last",nativeRoot:configDir};
  const bind=async(value=binding)=>store.saveConversationBinding(profileId,"chat","p",value);
  await bind();
  const dir=join(configDir,"acp-sessions",id);
  await mkdir(dir,{recursive:true});
  const database=join(dir,"store.db");
  await writeFile(database,"opaque");
  const activity="2026-11-20T09:30:00.000Z";
  await utimes(database,new Date(activity),new Date(activity));
  const meta=join(dir,"meta.json");
  await writeFile(meta,JSON.stringify({cwd:root,title:"Named by Cursor"}));
  const orphan=join(configDir,"acp-sessions","aaaaaaaa-0000-4000-8000-000000000000");
  await mkdir(orphan,{recursive:true});
  await writeFile(join(orphan,"store.db"),"other");
  await writeFile(join(orphan,"meta.json"),JSON.stringify({cwd:root,title:"Unrelated"}));
  await writeFile(join(orphan,"test.jsonl"),JSON.stringify({role:"user",message:{content:"not ours"}}));
  const chat={id:"chat",projectId:"p",preferences:{modelSelection:{profileId,model:"default"}},
    messages:[{role:"user",content:"older"},{role:"user",content:"question"},
      {role:"tool",content:"ignored"},{role:"assistant",content:"answer"}]};
  const records=new Map([["chat",chat]]);
  const create=vi.fn();
  const owner=new ModelCliOwner({pluginId:"yomni.model-cli",storagePath:root,signal,services:{
    recordsWrite:{call:create},recordsQuery:{call:async(method:string,input:{id:string})=>
      method==="list"?[...records.values()]:records.get(input.id)},
  }} as unknown as PluginContext);
  const context={projectId:"p",workspacePath:root,signal,workspaces:[{path:root,projectId:"p",projectName:"Workspace"}]};
  const scan=()=>owner.cursorHistory(signal,async()=>["p"]);
  const history=new SessionHistory(async()=>({records:[],partial:false}),undefined,async(_,agents)=>
    agents.has("cursor") ? scan() : []);
  return {owner,history,context,configDir,binding,bind,dir,database,activity,meta,scan,records,create};
}

it.each(["continue","resume-chat"])("routes %s through the panel to the original chat, never a terminal or copy",async action=>{
  const f=await fixture();
  const terminal=vi.fn(async()=>{throw new Error("unexpected terminal");});
  const presentation=vi.fn();
  const panel=sessionHistoryPanel(f.history,{
    workspaces:async()=>f.context.workspaces,prepareTerminal:terminal,queuePresentation:presentation,
    findChat:(row,p,signal)=>f.owner.resumeBoundHistoryChat(row,p,signal),
    openChat:(row,resume,context)=>f.owner.openHistoryChat(row,resume,context),
    reveal:async()=>{},openWorkspace:async()=>{},
  });
  const request:PluginUiRequest={id:panel.id,sessionId:"other",locale:"en"};
  const context={...f.context,sessionId:"other"} as unknown as ToolContext;
  const data=(await panel.render(request,context)).data as HistoryPanelView;
  const key=data.entries[0]!.key;
  await panel.act!({id:"session-action",value:JSON.stringify({key,action})},context,request);
  expect(presentation).toHaveBeenCalledWith({mode:"chat"},"chat","p");
  expect(terminal).not.toHaveBeenCalled();
  expect(f.create).not.toHaveBeenCalled();
  f.records.clear();
  await panel.act!({id:"refresh"},context,request);
  expect((await panel.render(request,context)).data).toMatchObject({entries:[]});
  f.history.close();
});

it("hides an ambiguous native handle instead of choosing a chat by list order",async()=>{
  const f=await fixture();
  const original=f.records.get("chat")!;
  f.records.set("duplicate",{...original,id:"duplicate"});
  await new ConnectionStore(root).saveConversationBinding(original.preferences.modelSelection.profileId,
    "duplicate","p",f.binding);
  expect(await f.scan()).toEqual([]);
});

it("lists only the owned ACP chat with its last exchange, and never offers terminal resume",async()=>{
  const f=await fixture();
  const page=await f.history.query({agents:["cursor"],scope:"workspace"},f.context);
  expect(page.entries).toHaveLength(1);
  const entry=page.entries[0]!;
  expect(entry).toMatchObject({title:"Named by Cursor",preview:"answer",updatedAt:f.activity});
  expect(entry.actions).toEqual(expect.arrayContaining(["continue","resume-chat"]));
  for (const action of ["resume","copy-command","open-log","handoff","delete"])
    expect(entry.actions).not.toContain(action);
  expect(f.history.details(entry.key,f.context).messages.map(m=>m.text)).toEqual(["question","answer"]);
  const record=(await f.history.perform(entry.key,"resume-chat",f.context)).conversation!;
  expect(record.path).toBe(f.database);
  expect(sessionResume(record)).toBeUndefined();
  expect(await f.owner.openHistoryChat(record,true,f.context)).toBe("chat");
  f.records.clear();
  await expect(f.owner.openHistoryChat(record,true,f.context)).rejects.toThrow();
  expect(await f.scan()).toEqual([]);
  expect(f.create).not.toHaveBeenCalled();
  f.history.close();
});

it("never discovers other clients through a recursive ACP transcript walk",async()=>{
  await fixture();
  expect((await scanSessionHistory(signal,root,{},new Set(["cursor"]))).records).toHaveLength(0);
});

it("rechecks the live handle before reopening and isolates accounts",async()=>{
  const f=await fixture();
  const record=(await f.scan())[0]!;
  await f.bind({...f.binding,threadId:"aaaaaaaa-0000-4000-8000-000000000000"});
  await expect(f.owner.openHistoryChat(record,true,f.context)).rejects.toThrow();
  expect(f.create).not.toHaveBeenCalled();
  await f.bind({...f.binding,nativeRoot:join(root,"other")});
  expect(await f.scan()).toEqual([]);
  await f.bind({...f.binding,threadId:"../escape"});
  expect(await f.scan()).toEqual([]);
});

it("observes late metadata, updated activity and missing stores on every refresh",async()=>{
  const f=await fixture();
  await rm(f.meta);
  expect(await f.scan()).toEqual([]);
  await writeFile(f.meta,JSON.stringify({cwd:"relative"}));
  expect(await f.scan()).toEqual([]);
  await writeFile(f.meta,JSON.stringify({cwd:root}));
  expect((await f.scan())[0]?.entry.updatedAt).toEqual(f.activity);
  const next=new Date("2026-12-02T01:00:00.000Z");
  await utimes(f.database,next,next);
  expect((await f.scan())[0]?.entry.updatedAt).toBe(next.toISOString());
  await rm(f.database);
  expect(await f.scan()).toEqual([]);
});

it("keeps another host's owned Cursor preview and drops an unlinked store on refresh", async () => {
  const f = await fixture();
  const chat = f.records.get("chat")!;
  chat.messages = [
    {role:"user",content:"older"},{role:"assistant",content:"do not show"},
    {role:"user",content:"Fix the build"}, {role:"tool",content:"private build log"},
    {role:"assistant",content:"Fixed."},
  ];
  const [owned] = await f.scan();
  expect(owned?.ownedChat).toMatchObject({projectId:"p",sessionId:"chat"});
  const remoteId = "bbbbbbbb-0000-4000-8000-000000000000";
  // Another host has already projected its own row. Its files need not be local.
  const remote = {
    ...owned!, id:remoteId,
    root:"/other/acp-sessions/" + remoteId, path:"/other/acp-sessions/" + remoteId + "/store.db",
    entry:{...owned!.entry,key:"separate",title:"Other project",preview:"Other reply"},
    messages:[{role:"assistant" as const,text:"Other reply"}],
    ownedChat:{sessionId:"remote-chat",projectId:"remote-project",profileId:"remote-profile"},
  };
  const history = new SessionHistory(async () => ({records:[remote],partial:false}), undefined, () => f.scan());
  try {
    const all = {...f.context, canNavigate:true};
    const first = await history.query({agents:["cursor"]},all);
    expect(history.page({agents:["cursor"]},f.context).entries.map(row=>row.key)).toEqual([owned!.entry.key]);
    expect(first.entries.map(e => e.key).sort()).toEqual([owned!.entry.key,"separate"].sort());
    expect(history.details(owned!.entry.key,f.context).messages.map(row=>[row.role,row.text])).toEqual([
      ["user","Fix the build"],["assistant","Fixed."],
    ]);
    expect(first.entries.find(e=>e.key===owned!.entry.key)?.updatedAt).toBe(f.activity);
    expect(history.details("separate",all).messages.map(row=>row.text)).toEqual(["Other reply"]);
    f.records.clear();
    const next = await history.query({agents:["cursor"]},all,true);
    expect(next.entries.map(e=>e.key)).toEqual(["separate"]);
    expect(next.entries[0]?.preview).toBe("Other reply");
    expect(f.create).not.toHaveBeenCalled();
  } finally { history.close(); f.history.close(); f.owner.close(); }
});

if(process.platform==="win32") {
  it("identifies a Cursor account after a Windows path case change without double-listing a store",async()=>{
    const f=await fixture();
    try {
      vi.stubEnv("CURSOR_CONFIG_DIR",f.configDir.toUpperCase());
      const [active]=await f.scan();
      expect(active?.ownedChat?.sessionId).toBe("chat");
      expect(await f.owner.openHistoryChat(active!,true,f.context)).toBe("chat");
      const row=f.records.get("chat")!;
      f.records.set("other",{...row,id:"other"});
      await new ConnectionStore(root).saveConversationBinding(row.preferences.modelSelection.profileId,
        "other","p",{...f.binding,nativeRoot:f.configDir.toUpperCase(),threadId:id.toUpperCase()});
      expect(await f.scan()).toEqual([]);
    } finally { f.history.close(); f.owner.close(); }
  });
}
