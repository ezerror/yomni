import { it, expect } from "vitest";
import { sessionRecord } from "../src/session-history";
import { historyChatWorkspace, SessionHistory, type HistoryContext } from "../src/session-history-service";

const directory = "/Users/ada/내 드라이브/école";
const row = (cwd:string) => sessionRecord("claude", "/tmp/history", "/tmp/history/"+cwd+"/one.jsonl", cwd,
  new Date(), {cwd,messages:[{role:"user",text:"question"}]});

it.each([
  ["darwin",directory.normalize("NFD"),directory,true],
  ["darwin",directory,directory.normalize("NFD"),true],
  ["darwin",directory,directory+"-other",false],
  ["darwin","/tmp/①","/tmp/1",false],
  ["linux",directory,directory.normalize("NFD"),false],
  ["linux","/tmp/User","/tmp/user",false],
  ["win32","C:\\Users\\Ada\\Work","c:/users/ada/work",true],
  ["win32","C:\\Users\\Ada\\Work","D:/users/ada/work",false],
] as const)("keeps scoped lists and chat destinations consistent on %s (%s vs %s)", async (platform,root,cwd,matched) => {
  const record = row(cwd);
  const history = new SessionHistory(async ()=>({records:[record],partial:false}));
  const workspace = {path:root,projectName:"test",projectId:"p"};
  const context:HistoryContext = {platform,signal:new AbortController().signal,
    projectId:"p",workspacePath:root,workspaces:[workspace]};
  try {
    const page = await history.query({agents:["claude"],scope:"workspace"},context);
    expect(page.entries.map(entry=>entry.cwd)).toEqual(matched?[cwd]:[]);
    expect(historyChatWorkspace(record,context)).toEqual(matched?workspace:undefined);
  } finally { history.close(); }
});

it("uses the deepest matching project and keeps normalized subdirectories out of exact chat binding", async () => {
  const root = directory.normalize("NFD");
  const workspaces = [{path:"/Users/ada",projectName:"parent",projectId:"other"},
    {path:root,projectName:"nested",projectId:"p"}];
  const record = row(directory+"/child");
  const history = new SessionHistory(async ()=>({records:[record],partial:false}));
  const context:HistoryContext = {platform:"darwin",signal:new AbortController().signal,projectId:"p",workspacePath:root,workspaces};
  try {
    const page = await history.query({agents:["claude"],scope:"project"},context);
    expect(page.entries[0]?.project).toBe("nested");
    expect(historyChatWorkspace(record,context)).toBeUndefined();
  } finally { history.close(); }
});
