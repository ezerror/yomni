import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "modera-multi-cli-"));
const fixture = join(data, "acp-fixture.cjs");
await writeFile(
  fixture,
  `
let effort;
const configOptions=[{id:'model',category:'model',type:'select',options:[{value:'fixture-model',name:'Fixture model'}]},{id:'thought',category:'thought_level',type:'select',options:[{value:'deep-mode',name:'Deep mode'}]}];
const emit = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line); let result={};
 if(m.method==='initialize')result={protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}};
 if(m.method==='session/new')result={sessionId:'fixture-session',configOptions};
 if(m.method==='session/set_config_option'){result={configOptions};if(m.params.configId==='thought')effort=m.params.value;}
 if(m.method==='session/prompt'){
   if(effort!=='deep-mode'||!m.params.prompt.some(p=>p.type==='image')){emit({id:m.id,error:{code:-32602,message:'Missing native effort or image'}});return;}
   if(m.params.prompt.some(p=>p.type==='text'&&p.text.includes('queue-first'))){setTimeout(()=>emit({id:m.id,result:{stopReason:'end_turn'}}),250);return;}
   emit({method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'tool_call',toolCallId:'tool-1',title:'Fixture tool',status:'in_progress'}}});
   emit({method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ACP fixture answer'}}}});
   emit({method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'tool_call_update',toolCallId:'tool-1',status:'completed',content:[{type:'content',content:{type:'text',text:'tool result'}}]}}});
   result={stopReason:'end_turn'};
 }
 if(m.id!==undefined)emit({id:m.id,result});
});`,
);
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.modera));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await page.getByRole("button", { name: "添加 CLI", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "本机 CLI", exact: true }).click();
  await page.getByRole("option", { name: "Kimi CLI", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "登录账户", exact: true }),
  ).toHaveCount(0);
  await dialog.getByLabel("CLI 程序路径", { exact: true }).fill(fixture);
  await dialog
    .getByRole("button", { name: "检测连接并获取模型", exact: true })
    .click();
  await expect(dialog.locator(".connection-model-option")).toHaveCount(1);
  await dialog.getByRole("button", { name: "添加模型", exact: true }).click();
  const manual = dialog.getByLabel("模型 ID 或 CLI 支持的别名", {
    exact: true,
  });
  await manual.fill("manual-disabled");
  await manual.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".connection-model-option")).toHaveCount(2);
  await dialog
    .locator(".connection-model-option")
    .filter({ hasText: "Fixture model" })
    .locator("input")
    .check();
  await dialog.getByRole("button", { name: "保存服务", exact: true }).click();
  await page
    .locator(".agent-connections-section")
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await expect(
    dialog
      .locator(".connection-model-option")
      .filter({ hasText: "manual-disabled" })
      .locator("input"),
  ).not.toBeChecked();
  await mkdir(resolve("outputs/agent-connections-review"), { recursive: true });
  await expect(dialog).toBeVisible();
  await page.screenshot({
    path: resolve("outputs/agent-connections-review/multi-cli.png"),
    animations: "disabled",
  });
  await dialog.getByRole("button", { name: "保存服务", exact: true }).click();
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await page
    .getByRole("button", { name: "模型与思考设置", exact: true })
    .click();
  await page.locator(".model-menu-row").first().click();
  await page
    .getByRole("button", { name: "fixture-model · Kimi CLI", exact: true })
    .click();
  await page
    .getByRole("button", { name: "模型与思考设置", exact: true })
    .click();
  await page.locator(".model-menu-row").nth(1).click();
  await page.getByRole("button", { name: "Deep mode", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "模型与思考设置", exact: true }),
  ).toContainText("Deep mode");
  const result = await page.evaluate(async () => {
    const [profile] = await window.modera.models.listProfiles();
    const chat = await window.modera.conversations
      .create("default")
      .then((result) => result.value);
    const [image] = await window.modera.attachments.upload([
      { name: "fixture.png", bytes: new Uint8Array([137, 80, 78, 71]) },
    ]);
    const run = async () => {
      const completion = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error("Fixture run timed out"));
        }, 20000);
        const off = window.modera.runs.onEvent((event) => {
          if (event.sessionId !== chat.id) return;
          if (event.type === "run.completed") {
            clearTimeout(timer);
            off();
            resolve(event.message.content);
          }
          if (event.type === "run.failed") {
            clearTimeout(timer);
            off();
            reject(new Error(event.message));
          }
        });
      });
      const started = await window.modera.runs.start({
        sessionId: chat.id,
        projectId: "default",
        content: "fixture prompt",
        attachmentIds: [image.id],
        selection: {
          profileId: profile.id,
          model: profile.models[0],
          reasoningEffort: "none",
          cliReasoning: "deep-mode",
        },
      });
      if (!started.ok) throw new Error(started.error.message);
      return completion;
    };
    const first = await run().catch((error) => {
      throw new Error(`first turn: ${error}`);
    });
    const second = await run().catch((error) => {
      throw new Error(`second turn: ${error}`);
    });
    const queuedChat = await window.modera.conversations
      .create("default")
      .then((result) => result.value);
    const queuedCompletions = new Promise((resolve, reject) => {
      const answers = [];
      const timer = setTimeout(() => {
        off();
        reject(new Error("Queued turns timed out"));
      }, 10000);
      const off = window.modera.runs.onEvent((event) => {
        if (event.sessionId !== queuedChat.id) return;
        if (event.type === "run.failed") {
          clearTimeout(timer);
          off();
          reject(new Error(event.message));
        }
        if (event.type === "run.completed") {
          answers.push(event.message.content);
          if (answers.length === 2) {
            clearTimeout(timer);
            off();
            resolve(answers);
          }
        }
      });
    });
    const queuedStart = await window.modera.runs.start({
      sessionId: queuedChat.id,
      projectId: "default",
      content: "queue-first",
      attachmentIds: [image.id],
      selection: {
        profileId: profile.id,
        model: profile.models[0],
        reasoningEffort: "none",
        cliReasoning: "deep-mode",
      },
    });
    if (!queuedStart.ok) throw new Error(queuedStart.error.message);
    const queued = await window.modera.runs.enqueue({
      runId: queuedStart.value.runId,
      sessionId: queuedChat.id,
      projectId: "default",
      content: "queue-second",
      attachmentIds: [image.id],
    });
    if (!queued.ok) throw new Error(queued.error.message);
    const queuedAnswers = await queuedCompletions;
    const queuedSaved = await window.modera.conversations
      .get(queuedChat.id)
      .then((result) => result.value);
    const saved = await window.modera.conversations
      .get(chat.id)
      .then((result) => result.value);
    return {
      first,
      second,
      toolCount: saved.messages.filter((m) => m.role === "tool").length,
      queuedAnswers,
      queuedUsers: queuedSaved.messages
        .filter((m) => m.role === "user")
        .map((m) => m.content),
      native:
        profile.modelConfigurations[profile.models[0]].cliReasoningOptions,
      efforts: profile.modelConfigurations[profile.models[0]].reasoningEfforts,
    };
  });
  expect(result.first).toBe("ACP fixture answer");
  expect(result.second).toBe("ACP fixture answer");
  expect(result.efforts).toEqual([]);
  expect(result.native).toEqual([{ id: "deep-mode", label: "Deep mode" }]);
  expect(result.toolCount).toBe(2);
  expect(result.queuedAnswers).toEqual(["", "ACP fixture answer"]);
  expect(result.queuedUsers).toEqual(["queue-first", "queue-second"]);
  console.log(
    "Multi-CLI UI, disabled manual model persistence, ACP discovery, prompt and resume passed (fixture, no inference).",
  );
} finally {
  await app?.close();
}
