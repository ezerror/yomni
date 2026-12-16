import assert from "node:assert/strict";

export async function compareCodexChildren(upstream, local) {
  const ref = await upstream.import("/src/main/codex/app-server/shared-servers/codex-shared-server-frames.ts");
  const collab = await upstream.import("/src/main/codex/structured/items/codex-collab-agent-tool-call.ts");
  const impl = await local.import("/src/protocols/codex-children.ts");
  const tools = await local.import("/src/protocols/codex-collaboration.ts");
  const aliases = [{ threadId:"a" }, { thread_id:"b" }, { thread:{id:"c"} }, {}, {threadId:1}];
  const identity = await local.import("/src/protocols/codex-frame-identity.ts");
  for (const p of aliases) assert.equal(identity.codexThreadId(p) ?? null,ref.codexFrameThreadId(p));
  for (const p of [{turnId:"a"}, {turn:{id:"b"}}, {turnId:"c",turn:{id:"c"}}, {}, {turnId:1}])
    assert.equal(identity.codexTurnId(p) ?? null,ref.codexTurnId(p));
  const activity = {type:"subAgentActivity",agentThreadId:"one",kind:"started"};
  const call = {type:"collabAgentToolCall",tool:"spawnAgent",receiverThreadIds:["one","two","one","",7]};
  const items = [
    {}, activity, ...["root","/root/","root/a","root/a/b"].map(agentPath=>({...activity,agentPath})),
    call, {...call,tool:"wait",agentsStates:{one:{status:"notFound"}}}, {...call,status:"failed"},
    {...call,tool:"sendInput"}, {...call,receiverThreadIds:1}, {...call,tool:null},
  ];
  for (const item of items) assert.deepEqual(impl.codexHelperIds(item),ref.codexChildThreadIdsInItem(item));
  const histories = [
    {}, {thread:{turns:[{items}]}}, {data:[{items:[activity]},{items:[call]}]},
    {thread:{turns:[{items:[call]}]},data:[{items:[activity]}]},
    {thread:{turns:[null,{items:1},{items:[undefined,{},call]}]}},
    {data:[{items:Array.from({length:500},(_,i)=>({...activity,agentThreadId:"old"+i}))}]},
  ];
  for (const result of histories)
    assert.deepEqual(Array.from(impl.codexHistoryHelpers(result),h=>h.id),ref.codexChildThreadIdsInHistory(result));
  const prompts = ["","   ","  hello\n there ", "a".repeat(80),"a".repeat(78)+"🌳more", "项目".repeat(55)];
  for (const prompt of prompts)
    assert.equal(tools.codexHelperLabel({...call,prompt}) ?? null,collab.codexCollabHelperLabel(prompt));
  const {codexCollabAgentToolCallBody} = await upstream.import(
    "/src/main/codex/structured/items/codex-collab-agent-item-translation.ts");
  const name = id => id === "one" ? "Review" : "Check";
  const compare = (item, started) => {
    const expected = codexCollabAgentToolCallBody(item,name,started);
    const ledger = new tools.CodexCollaboration(name);
    if (started) ledger.accept("item/started",started);
    const actual = ledger.accept(item.status==="inProgress"?"item/started":"item/completed",item);
    assert.deepEqual([actual.name,actual.status,actual.output,actual.input.description],
      [expected.name,expected.state,expected.output?.head ?? "",expected.input?.description]);
    assert(!Object.hasOwn(actual.input,"agents"));
  };
  const base = {...call,id:"pair",receiverThreadIds:["one"],status:"completed"};
  const rows = ["spawnAgent","sendInput","resumeAgent","wait","closeAgent","sendMessage",
    "followupTask","interruptAgent","listAgents"].map(tool=>({...base,tool}));
  for (const row of rows) {
    compare({...row,status:"inProgress"});
    compare({...row,agentsStates:{one:{status:"completed",message:"ok"}}});
  }
  const wait = {...base,tool:"wait"};
  const statuses = ["pendingInit","running","interrupted","completed","shutdown","notFound","errored"];
  for (const status of statuses) compare({...wait,agentsStates:{one:{status}}});
  compare({...wait,receiverThreadIds:[]},wait);
  compare({...wait,receiverThreadIds:["two"],agentsStates:{
    one:{status:"completed",message:"OK"},two:{status:"errored",message:"not ready"},
  }},wait);
  compare({...base,receiverThreadIds:[],status:"failed"});
  compare({...wait,status:"interrupted"});
  return { aliases:aliases.length, items:items.length, labels:prompts.length, histories:histories.length,
    collaboration:rows.length*2+statuses.length+4 };
}
