import assert from "node:assert/strict";

export async function compareVendorAcp(upstream,local) {
  const base = "/src/main/acp/acp-dialects/";
  const localFormats = await local.import("/src/protocols/vendor-acp.ts");
  const shell = "hello\n<shellId: task completed with exit code -2>";
  const cases = {
    copilot: [
      {content:shell,contents:[{type:"shell_exit",exitCode:-2}]},
      {content:shell,contents:[{type:"echo"}]},
      {content:"ok",contents:[{type:"shell_exit",exitCode:0}]},
      {content:"no metadata"}, {contents:[{}]},
    ],
    droid: [
      "Error: Command failed (exit code: -9)\nhello\n\n[Process exited with code -9]",
      "Command completed successfully\n[Process exited with code 0]",
      "hello"+"\n".repeat(65536)+"[Process exited with code 0]",
      "ordinary note", {text:"Running in background"},
    ],
    "qwen-code":[
      {type:"shell_result",output:"normal",exitCode:0},
      {type:"shell_result",output:"partial",exitCode:null,error:"spawn failure"},
      {type:"shell_result",output:"",exitCode:-1,error:"timeout"},
      "old cli", {type:"shell_result",output:3,exitCode:0},
    ],
  };
  let comparisons=0;
  const text = value => ({type:"content",content:{type:"text",text:value}});
  for (const [agent,samples] of Object.entries(cases)) {
    const flavor=agent==="qwen-code"?"qwen":agent;
    const upstreamModule=await upstream.import(base+agent+"-dialect.ts");
    const dialect=upstreamModule[agent.replace("-","_").toUpperCase()+"_ACP_DIALECT"];
    const actual=localFormats[flavor+"ToolFormat"];
    for (const rawOutput of samples) {
      for (const status of ["in_progress","failed","completed"]) {
        const copy = typeof rawOutput==="string" ? rawOutput : rawOutput.content ?? "rendered";
        const value = {status,rawOutput,content:[text(copy),text("extra"),{type:"diff",path:"a",newText:"hello"}]};
        assert.deepEqual(actual.normalize(structuredClone(value)),dialect.normalizeToolUpdate(structuredClone(value)));
        comparisons++;
      }
    }
    if (flavor !== "qwen") continue;
    const extensions=localFormats.qwenExtensions;
    assert.deepEqual(extensions.settle("craft/drainMidTurnQueue",{}),dialect.settleRequest("craft/drainMidTurnQueue",{}));
    const method="session/request_permission";
    const params={toolCall:{_meta:{qwenInteractionKind:"user_question",qwenQuestions:[
      {question:"Select",multiSelect:true,header:"Options",options:[{label:"X"},{label:"Y",description:"Choice Y"}]},
      {question:"Explain",options:[]},
    ]}}};
    const form=extensions.question(method,params), reference=dialect.request(method,params);
    assert.deepEqual(form.body.questions,reference.body.questions);
    for (const response of [null,{kind:"answers",answers:[
      {questionId:"0",optionIds:["o2","o1"]},{questionId:"1",optionIds:[],other:" custom "},
    ]}]) assert.deepEqual(form.reply(response),reference.reply(response));
  }
  const more = {
    cline: [
      {rawInput:{commands:["a","b"]},rawOutput:[{result:"first"},{result:"second",success:false}]},
      {rawOutput:{result:"",error:"error",success:false}},
      {rawOutput:[0,-2,3].map(code=>JSON.stringify({result:"[Command exited with code "+code+"]\nstdout"})).join("\n")},
      {rawOutput:[{result:"valid"},{result:null}]},
      {rawOutput:"not json"},
      {rawOutput:[]},
    ],
    hermes: [
      {kind:"execute",content:[text("$ echo hello")]},
      {kind:"execute",content:[text("$ echo hello")],rawInput:{command:"original"}},
      {locations:[{path:"/workspace/a"}]},
      {content:[text("terminal result\n- **exit_code:** 0")]},
      {content:[text("terminal result\n- **output:** hi\n- **exit_code:** -3\n- **error:** exit"),text("extra")]},
      {content:[text("terminal result\n- **output:** hi\n- **exit_code:** 0\n- **exit_code:** 1")]},
      {content:[text("terminal result\n- **exit_code:** 0\n- **saved:** details")]},
    ],
  };
  for(const [name,samples] of Object.entries(more)){
    const dialect=(await upstream.import(base+name+"-dialect.ts"))[name.toUpperCase()+"_ACP_DIALECT"];
    const format=(await local.import("/src/protocols/"+name+"-acp.ts"))[name+"ToolFormat"];
    for(const sample of samples) for(const status of ["in_progress","completed","failed"]) {
      const frame={status,title:"terminal: sample",...sample};
      const expected=dialect.normalizeToolUpdate(structuredClone(frame));
      assert.deepEqual(format.normalize(structuredClone(frame)),{...expected,title:dialect.toolName(expected)});
      comparisons++;
    }
  }
  return {comparisons,questions:2,queue:1};
}
