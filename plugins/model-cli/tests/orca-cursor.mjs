import assert from "node:assert/strict";

export async function compareCursor(upstream, local) {
  const {CURSOR_ACP_DIALECT: dialect} = await upstream.import("/src/main/acp/acp-dialects/cursor-dialect.ts");
  const {readCursorModelCatalog} = await upstream.import("/src/main/acp/acp-dialects/cursor-model-catalog.ts");
  const {cursorExtensions: actual, cursorToolFormat} = await local.import("/src/protocols/cursor-acp.ts");
  assert.deepEqual(actual.clientMeta,dialect.clientCapabilities._meta);
  const effort = {type:"select",category:"thought_level",id:"effort",name:"Effort",currentValue:"low",
    options:["low","high","extra-high"].map(value=>({value,name:value}))};
  const models = ["default","gpt","gpt-5","gpt-5-fast","claude-opus-4-6"].map(value=>({
    value,name:value,configOptions:[effort],
  }));
  const request = async (method,params)=>{
    assert.equal(method,"cursor/list_available_models");
    assert.deepEqual(params,{});
    return {models};
  };
  const expected = await readCursorModelCatalog({requestSessionFreeExtension:request});
  const observed = await actual.catalog({request},{});
  assert.equal(expected[0].efforts.length,3);
  assert.deepEqual(observed.map(m=>[m.id,m.name,m.reasoningOptions.map(o=>[o.id,o.label]),
    m.reasoningOptions.find(o=>o.isDefault)?.id]),expected.map(m=>[m.id,m.label,m.efforts.map(o=>[o.value,o.label]),m.defaultEffort]));
  const names = ["cursor-gpt-5-xhigh-fast","claude-4.6-opus-high-thinking","gpt-5-fast","gpt-5-low","auto"];
  for (const name of names) {
    const listed = models.map(m=>m.value);
    const mapped = dialect.chatModelIds.get(name) ?? name;
    const choice = listed.includes(mapped) ? {model:mapped} : dialect.unlistedChatModel(name,listed);
    assert(choice);
    const result = actual.selection({configOptions:[{type:"select",id:"model",options:models}]},name);
    assert.equal(result.model,choice.model);
    assert.equal(result.effort,dialect.chatEffortIds.get(choice.effort) ?? choice.effort);
    assert.equal(result.options?.fast,choice.fastMode);
    assert.equal(result.options?.thinking,choice.thinking);
  }
  const questions = [{id:"a",prompt:"Pick",allowMultiple:true,options:[{id:"1",label:"One"},{id:"2",label:"Two"}]}];
  const offered = ["cursor/ask_question",{questions}];
  const reference = dialect.request(...offered);
  const form = actual.question(...offered);
  assert.deepEqual(form.body.questions,reference.body.questions);
  for (const answer of [null,{kind:"answers",answers:[{questionId:"a",optionIds:["1","2"]}]}])
    assert.deepEqual(form.reply(answer),reference.reply(answer));
  for (const method of ["cursor/task","cursor/update_todos","cursor/generate_image","cursor/create_plan"]) {
    const params = {overview:"Plan"};
    const origin = dialect.settleRequest(method,params);
    const value = actual.settle(method,params);
    assert.deepEqual(value.reply,origin.reply);
    assert.equal(value.text,origin.plan);
  }
  const update = {content:[{type:"diff",path:"hello",oldText:"-- /dev/null",newText:"++ b/hello\nfirst\n"},
    {type:"diff",path:"other",oldText:"existing",newText:"other"}]};
  assert.deepEqual(cursorToolFormat.normalize(update),dialect.normalizeToolUpdate(update));
  return {models:models.length,variants:names.length,questionReplies:2,settlements:4,diffs:2};
}
