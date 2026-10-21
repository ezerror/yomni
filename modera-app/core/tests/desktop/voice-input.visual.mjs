import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Production audio controls/capture/draft UI, with deterministic microphone and plugin IPC.
// This verifies interaction and lifecycle, not speech model accuracy.
const artifacts = resolve("artifacts/voice-input");
await mkdir(artifacts, { recursive: true });
const bundle = await build({
  stdin: {
    resolveDir: resolve("."),
    loader: "tsx",
    contents: `
    import React, { useState, useRef } from 'react';
    import { createRoot } from 'react-dom/client';
    import { PromptInputSurface, PromptInputTextarea, PromptInputToolbar, PromptInputActions, PromptInputSubmit } from '../modera-ui/src/chat.tsx';
    import { PluginUiProvider } from './core/apps/desktop/src/renderer/src/features/plugin-ui/PluginUiProvider.tsx';
    import { PluginComposerActionsSlot } from './core/apps/desktop/src/renderer/src/features/plugin-ui/PluginComposerSlot.tsx';
    import { PluginAudioDraft } from './core/apps/desktop/src/renderer/src/features/plugin-ui/PluginAudioDraft.tsx';
    import i18n from 'i18next'; import { initReactI18next } from 'react-i18next';
    i18n.use(initReactI18next).init({ lng: 'zh-CN', resources: { 'zh-CN': { core: {} } }, initImmediate: false });
    const descriptor = {id:'example.mic', owner:'example', slot:'pal.conversation.composer', audioInput:{contributionId:'example.transcribe'}};
    const pending = new Map();
    window.fixture = {realtime:true, optimize:true, chunks:0, stopped:0, cancelled:0, liveFailure:false, honorCancel:true};
    let changed;
    window.refreshVoice = () => changed({owner:'example'});
    window.resolveAudio = (task, text) => { const item = [...pending.values()].find(item => item.task === task); if (!item) throw Error('Missing pending '+task); pending.delete(item.id); item.resolve([{type:'insertText',text}]); };
    window.modera = {
      plugins:{ uiList:async()=>[descriptor], list:async()=>({plugins:[]}), onUiChanged:cb=>{changed=cb;return()=>{}},
        uiRequest:async()=>({title:'语音输入',children:[],audioInput:{ready:true,realtime:window.fixture.realtime,optimize:window.fixture.optimize}}) },
      runs:{onEvent:()=>()=>{}},
      composer:{list:async()=>[{id:'example.transcribe',audioInput:{maxDurationSeconds:120}}],
        cancel:async id=>{window.fixture.cancelled++; const item=pending.get(id); if(item && window.fixture.honorCancel){pending.delete(id);item.reject(Error('Cancelled'));}},
        call:async value=>{
          if(value.request.audioSession?.operation==='close')return [];
          if(value.request.audioSession?.operation==='chunk'){window.fixture.chunks++;if(window.fixture.liveFailure)throw Error('Offline');return [{type:'insertText',text:'正在说的话'}];}
          return await new Promise((resolve,reject)=>pending.set(value.requestId,{id:value.requestId,task:value.request.audioTask,resolve,reject}));
        }
      }
    };
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[{stop:()=>window.fixture.stopped++}]})}});
    window.AudioContext = class {
      sampleRate=16000; destination={}; timer;
      async resume(){} async close(){clearInterval(this.timer)}
      createMediaStreamSource(){return {connect(){},disconnect(){}}}
      createScriptProcessor(){const processor={onaudioprocess:null,connect(){},disconnect(){}};let tick=0;
        this.timer=setInterval(()=>{tick++;processor.onaudioprocess?.({inputBuffer:{getChannelData:()=>new Float32Array(4096).fill((tick%10)/70)}})},100);return processor;}
    };
    function App(){
      const [input,setInput]=useState('原有输入'),[voice,setVoice]=useState(null),[session,setSession]=useState(''),[disabled,setDisabled]=useState(false);
      const current=useRef(input);current.current=input;
      window.switchVoiceSession=()=>setSession('another-session');window.disableVoice=()=>setDisabled(true);
      return <PluginUiProvider projectId='default' sessionId={session} openConversation={async()=>true}>
        <PromptInputSurface className='composer' data-voice-active={voice?'true':undefined}>
          <PromptInputTextarea value={input} onChange={e=>setInput(e.target.value)} aria-label='输入'/>
          <PluginAudioDraft voice={voice} zh />
          <PromptInputToolbar><span>模型和其他操作</span><PromptInputActions>
            <span>模型选项</span><PluginComposerActionsSlot disabled={disabled} onVoiceChange={setVoice} onInsertText={text=>setInput(current.current+'\\n'+text)}/>
            <PromptInputSubmit disabled={!!voice} aria-label='发送'>↑</PromptInputSubmit>
          </PromptInputActions></PromptInputToolbar>
        </PromptInputSurface>
      </PluginUiProvider>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `,
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  write: false,
  loader: { ".css": "empty" },
  alias: {
    react: resolve("node_modules/react"),
    "react-dom": resolve("node_modules/react-dom"),
  },
});
const sheets = await Promise.all(
  [
    "../modera-ui/src/chat.css",
    "core/apps/desktop/src/renderer/src/features/plugin-ui/plugin-slots.css",
  ].map((path) => readFile(path, "utf8")),
);
const html = `<html><meta charset="utf-8"><style>
  :root{--surface:#fcfcfc;--surface-hover:#f1f1f1;--text:#252525;--text-muted:#6b6b6b;--border:#dedede;--accent:#444;--mu-card:#fcfcfc;--mu-ink:#252525;--mu-muted:#6b6b6b;--mu-line:#e9e9e9;--mu-control-radius:30px}
  *{box-sizing:border-box}body{margin:0;padding:70px 24px;font-family:Arial,sans-serif;background:#fafafa}.composer{max-width:1100px;margin:auto;padding:12px;border-radius:30px}.mu-prompt-input-toolbar{min-height:44px}.mu-prompt-input-options{margin-left:auto}
  ${sheets.join("\n")}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script></html>`;
await writeFile(resolve(artifacts, "preview.html"), html);
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 520 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("https://modera.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: html }),
  );
  const reset = async () => {
    await page.goto("https://modera.test/");
    await expect(
      page.getByRole("button", { name: "语音输入", exact: true }),
    ).toBeEnabled();
  };
  const start = async () => {
    await page.getByRole("button", { name: "语音输入", exact: true }).click();
    await expect(page.getByRole("button", { name: "停止录音" })).toBeVisible();
  };
  const stop = async () => {
    await page.getByRole("button", { name: "停止录音" }).click();
    await expect(page.locator(".plugin-audio-phase")).toHaveText("正在转写");
  };
  const resolveAudio = async (task, text) => {
    await page.evaluate(({ task, text }) => window.resolveAudio(task, text), {
      task,
      text,
    });
  };
  await reset();
  await start();
  await expect(page.locator(".composer-voice-text")).toHaveText("正在说的话");
  await expect(page.getByLabel("输入", { exact: true })).toHaveValue(
    "原有输入",
  );
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  await page.screenshot({ path: resolve(artifacts, "recording.png") });
  await page.getByLabel("输入", { exact: true }).fill("原有输入和新增文字");
  await stop();
  await page.screenshot({ path: resolve(artifacts, "transcribing.png") });
  await resolveAudio("transcribe", "完整的转写原文");
  await expect(page.getByRole("status")).toHaveText("正在整理文字");
  await resolveAudio("polish", "整理后的最终文字。");
  await expect(page.getByLabel("输入", { exact: true })).toHaveValue(
    "原有输入和新增文字\n整理后的最终文字。",
  );
  await expect(page.locator(".composer-voice-draft")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.fixture.stopped)).toBe(1);

  // Cancellation suppresses late results even when the mocked backend ignores abort.
  await reset();
  await page.evaluate(() => {
    window.fixture.honorCancel = false;
  });
  await start();
  await expect(page.locator(".composer-voice-text")).toBeVisible();
  await stop();
  await page.getByRole("button", { name: "取消语音输入" }).click();
  await resolveAudio("transcribe", "不应写入");
  await expect(page.getByLabel("输入", { exact: true })).toHaveValue(
    "原有输入",
  );
  await expect(page.locator(".plugin-audio-active")).toHaveCount(0);

  // Low-resource mode never invokes live inference; final-only mode still works.
  await reset();
  await page.evaluate(() => {
    window.fixture.realtime = false;
    window.fixture.optimize = false;
    window.refreshVoice();
  });
  await start();
  await page.waitForTimeout(750);
  expect(await page.evaluate(() => window.fixture.chunks)).toBe(0);
  await stop();
  await resolveAudio("transcribe", "低配模式文字");
  await expect(page.getByLabel("输入", { exact: true })).toHaveValue(
    "原有输入\n低配模式文字",
  );

  // Failure of the streaming model preserves the stop-and-transcribe path.
  await reset();
  await page.evaluate(() => {
    window.fixture.liveFailure = true;
    window.fixture.optimize = false;
    window.refreshVoice();
  });
  await start();
  await expect(page.locator(".composer-voice-draft")).toContainText(
    "停止后仍会完整转写",
  );
  await stop();
  await resolveAudio("transcribe", "回退后的文字");
  await expect(page.getByLabel("输入", { exact: true })).toHaveValue(
    "原有输入\n回退后的文字",
  );

  await reset();
  await start();
  await page.evaluate(() => window.switchVoiceSession());
  await expect(page.locator(".plugin-audio-active")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.fixture.stopped)).toBe(1);
  await expect(page.getByLabel("输入", { exact: true })).toHaveValue(
    "原有输入",
  );
  await reset();
  await start();
  await page.evaluate(() => window.disableVoice());
  await expect(page.locator(".plugin-audio-active")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.fixture.stopped)).toBe(1);

  await reset();
  await page.setViewportSize({ width: 390, height: 520 });
  await start();
  await expect(page.locator(".composer-voice-text")).toBeVisible();
  await page.screenshot({ path: resolve(artifacts, "recording-narrow.png") });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
  console.log(
    "PASS: recording UI, live draft, final cleanup, edited draft preservation, cancellation, low-resource mode, streaming fallback, scope change, disabled cleanup, narrow layout",
    artifacts,
  );
} finally {
  await browser.close();
}
