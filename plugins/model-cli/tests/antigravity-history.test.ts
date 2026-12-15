import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

const id = "aaaa-bbbb";
const signal = new AbortController().signal;
const time = "2026-05-01T10:00:00.000Z";
const first = { source:"USER_EXPLICIT", type:"USER_INPUT", created_at:time,
  content:"<context>ignore</context><USER_REQUEST>question</USER_REQUEST>" };
const second = { source:"MODEL", type:"PLANNER_RESPONSE", content:"answer", model:"sample", step_index:"2" };
const lines = (...rows: object[]) => rows.map(row=>JSON.stringify(row)+"\n").join("");
let home:string, root:string, compact:string, full:string;
const scan = () => scanSessionHistory(signal,home,{},new Set(["antigravity"]));
const cache = (name:string, value:object) => writeFile(join(root,"cache",name+".json"),JSON.stringify(value));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(),"agy space "));
  root = join(home,".gemini","antigravity-cli");
  const logs = join(root,"brain",id,".system_generated","logs");
  await mkdir(logs,{recursive:true});
  await mkdir(join(root,"cache"));
  compact = join(logs,"transcript.jsonl");
  full = join(logs,"transcript_full.jsonl");
  await writeFile(compact,lines(first,second));
});
afterEach(async () => rm(home,{recursive:true,force:true,maxRetries:3}));

it("prefers the full transcript, filters tools and excludes other similarly named files", async () => {
  await writeFile(full,lines(first,{...second,type:"TOOL_CALL",content:"tool"},{...second,content:"full"},
    {source:"USER",type:"REQUEST",content:"<USER_REQUEST>follow-up"})+"{partial");
  await writeFile(join(root,"brain",id,"transcript.jsonl"),lines(first));
  await writeFile(join(root,"session.json"),JSON.stringify({ id, messages:[{role:"user",content:"old"}] }));
  const {records,partial} = await scan();
  expect(partial).toBe(false);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({id,path:full,root,entry:{model:"sample",createdAt:time},
    messages:[{role:"user",text:"question"},{role:"assistant",text:"full"},{role:"user",text:"follow-up"}]});
});

it.each(["direct","last","project","reverse","uri","prompt","ambiguous","truncated","multiple","unrelated"])(
  "resolves only unambiguous workspaces (%s)", async mode => {
    const direct = mode === "direct";
    const display = mode === "truncated" ? "question..." : "question";
    const row = { display, workspace:home,timestamp:time, ...(direct && {conversationId:id}) };
    if (["direct","prompt","ambiguous","truncated","unrelated"].includes(mode))
      await writeFile(join(root,"history.jsonl"),lines(
        {...row,...(mode==="unrelated" && {timestamp:"2026-05-01T10:00:03Z"})},
        ...(mode==="ambiguous" ? [{...row,workspace:join(home,"other")}] : [])));
    if (mode==="last") await cache("last_conversations",{[home]:id});
    if (mode==="project" || mode==="reverse") await cache("projects",mode==="project"?{key:home}:{[home]:"key"});
    const uri = pathToFileURL(home).href.replace(/\/([A-Za-z]):\//,"/$1%3A/");
    const summary = mode==="uri" || mode==="multiple" ? { WorkspaceURIs:mode==="uri"?[uri]:[uri,uri] } : {ProjectID:"key"};
    await cache("conversation_metadata",{conversations:{[id]:{summary}}});
    const {records} = await scan();
    expect(records).toHaveLength(1);
    expect(records[0]?.entry.cwd).toBe(["ambiguous","truncated","multiple","unrelated"].includes(mode)?undefined:home);
  });

it("refreshes unchanged logs when project data changes, and keeps one key through compaction and truncation", async () => {
  const history = new SessionHistory((s,_home,_env,agents,store,notify)=>
    scanSessionHistory(s,home,{},agents,store,notify));
  const context = {signal,projectId:"project",workspacePath:home,
    workspaces:[{projectId:"project",projectName:"Project",path:home}],chatSources:[{agent:"antigravity",root}]};
  const refresh = () => history.refresh(context,["antigravity"],true);
  try {
    const key = (await scan()).records[0]!.entry.key;
    await refresh();
    expect(history.details(key,context).actions).not.toContain("resume-chat");
    await cache("last_conversations",{[home]:id});
    await refresh();
    expect(history.details(key,context).actions).toContain("resume-chat");
    expect((await history.perform(key,"resume",context)).launch).toMatchObject({
      executable:"agy",args:["--conversation",id],cwd:home,
    });
    await writeFile(full,lines(first,second));
    await appendFile(full,lines({...second,content:"latest"}));
    await refresh();
    expect((await history.perform(key,"resume-chat",context)).conversation).toMatchObject({path:full,entry:{preview:"latest"}});
    await writeFile(full,lines({...first,content:"replacement"}));
    await refresh();
    expect(history.details(key).messages.map(m=>m.text)).toEqual(["replacement"]);
    await writeFile(join(root,"history.jsonl"),lines({conversationId:id,workspace:join(home,"other"),timestamp:time}));
    await cache("conversation_metadata",{conversations:{[id]:{summary:{WorkspaceURIs:[pathToFileURL(home).href]}}}});
    await refresh();
    expect(history.details(key,context).actions).not.toContain("resume-chat");
    expect(history.details(key,context).actions).not.toContain("resume");
  } finally { history.close(); }
});
