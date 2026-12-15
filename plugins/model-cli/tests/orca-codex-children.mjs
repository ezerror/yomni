import assert from "node:assert/strict";

export async function compareCodexChildren(upstream, local) {
  const ref = await upstream.import("/src/main/codex/app-server/shared-servers/codex-shared-server-frames.ts");
  const collab = await upstream.import("/src/main/codex/structured/items/codex-collab-agent-tool-call.ts");
  const impl = await local.import("/src/protocols/codex-children.ts");
  const aliases = [{ threadId:"a" }, { thread_id:"b" }, { thread:{id:"c"} }, {}, {threadId:1}];
  for (const p of aliases) assert.equal(impl.codexThreadId(p) ?? null,ref.codexFrameThreadId(p));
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
    assert.equal(impl.codexHelperLabel({...call,prompt}) ?? null,collab.codexCollabHelperLabel(prompt));
  return { aliases:aliases.length, items:items.length, labels:prompts.length, histories:histories.length };
}
