import { expect, it } from "vitest";
import { codexTool } from "../src/protocols/tool-events";
import { codexTurnMessages } from "../src/protocols/codex-history-items";

const item = (tool:string, props:object={}) => ({
  type:"collabAgentToolCall",id:"call",tool,status:"completed",receiverThreadIds:["thread-private"],...props,
});
const completed = (tool:string, props:object={})=>codexTool("item/completed",{item:item(tool,props)});

it.each([
  ["spawnAgent","spawn_agent","Spawned"],["sendInput","send_input","Sent input"],
  ["closeAgent","close_agent","Closed"],["wait","wait_agent","done"],
  ["resumeAgent","resume_agent","Completed - done"],["sendMessage","send_message","Completed - done"],
  ["followupTask","followup_task","Completed - done"],["interruptAgent","interrupt_agent","Completed - done"],
  ["listAgents","list_agents","Completed - done"],
])("pairs %s with the correct action and result",(tool,name,output)=>{
  const event=completed(tool,{agentsStates:{"thread-private":{status:"completed",message:"done"}}});
  expect(event).toMatchObject({id:"call",name,status:"completed",output});
  expect(JSON.stringify(event)).not.toContain("thread-private");
});

it.each([
  ["pendingInit","Pending init"],["running","Running"],["interrupted","Interrupted"],
  ["completed","Completed"],["shutdown","Shutdown"],["notFound","Not found"],["errored","Error - Agent errored"],
])("retains helper state %s separately from the successful wait", (status,output)=>{
  expect(completed("wait",{agentsStates:{"thread-private":{status}}})).toMatchObject({status:"completed",output});
});

it("does not turn an interrupted wait into a successful result",()=>{
  expect(completed("wait",{status:"interrupted"})).toMatchObject({status:"failed",output:"Finished waiting"});
  expect(completed("spawnAgent",{receiverThreadIds:[],status:"failed"}))
    .toMatchObject({status:"failed",output:"Agent spawn failed"});
});

it("describes the spawn and retains launch options without exposing receiver IDs",()=>{
  const props={prompt:"Review   page\n headings",model:"local",reasoningEffort:"high"};
  expect(completed("spawnAgent",props)?.input).toEqual({...props,description:"Review page headings"});
});

it("rebuilds a failed and successful pair in receiver order on history import",()=>{
  const items=[
    item("spawnAgent",{id:"a",prompt:"Review",receiverThreadIds:["a-private"]}),
    item("spawnAgent",{id:"b",prompt:"Compile",receiverThreadIds:["b-private"]}),
    item("wait",{receiverThreadIds:["b-private","a-private","b-private"],agentsStates:{
      "a-private":{status:"completed",message:"ok"},
      "b-private":{status:"errored",message:"failure"},
      "c-private":{status:"completed",message:"foreign result"},
    }}),
  ];
  const messages=codexTurnMessages({id:"t",status:"completed",items});
  expect(messages.at(-1)?.content).toBe("Compile: Error - failure\nReview: ok");
  expect(messages.at(-2)?.toolCalls?.[0]?.input).toMatchObject({description:"Compile, Review"});
  expect(messages.at(-2)?.toolCalls?.[0]?.id).toBe(messages.at(-1)?.toolCallId);
  expect(JSON.stringify(messages)).not.toContain("-private");
});
