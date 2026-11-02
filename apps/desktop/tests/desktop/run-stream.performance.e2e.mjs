import { _electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

// Transport/subscription benchmark only. Markdown parsing and long-document
// layout are covered by the separate renderer fixture, not this lightweight UI.
const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "../..");
const artifacts = join(root, "artifacts/render-performance");
await mkdir(artifacts, { recursive: true });
const temporary = await mkdtemp(join(artifacts, "run-stream-"));
const count = 100_000;
const burstSize = 128;
const intervalMs = 16;
const interactionBudgetMs = 250;
const sessions = ["session-a", "session-b"];
const packet = (index) => `packet-${String(index).padStart(6, "0")} `;
const expected = sessions.map((sessionId, parity) => {
  const parts = [];
  for (let index = parity; index < count; index += sessions.length)
    parts.push(packet(index));
  const text = parts.join("");
  return {
    sessionId,
    packets: parts.length,
    characters: text.length,
    sha256: createHash("sha256").update(text).digest("hex"),
  };
});

await writeFile(
  join(temporary, "preload.cjs"),
  `const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('storm',{
 runs:{list:()=>ipcRenderer.invoke('test:run-list'),onEvent:callback=>{
  const listener=(_event,value)=>callback(value);ipcRenderer.on('test:run-event',listener);
  return()=>ipcRenderer.removeListener('test:run-event',listener);
 }},
 lifecycle:()=>ipcRenderer.invoke('test:run-lifecycle'),
 start:()=>ipcRenderer.invoke('test:run-storm')
});`,
);

await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
import React,{useEffect,useState}from'react';
import{createRoot}from'react-dom/client';
import{RunStreamStore,connectRunStreams}from'./../../plugins/workbench/src/frontend/features/chat/run-stream-store';
import{useRunningSessions,useSessionRunStream}from'./../../plugins/workbench/src/frontend/features/chat/useRunStreams';
const store=new RunStreamStore();
const sessions=${JSON.stringify(sessions)};
const counters={shell:0,bodies:{'session-a':0,'session-b':0,'unrelated':0},notifications:{'session-a':0,'session-b':0,'unrelated':0},rawPackets:0,refreshes:0};
for(const session of [...sessions,'unrelated'])store.subscribe(session,()=>counters.notifications[session]++);
const api={
 list:()=>window.storm.runs.list().then(value=>{window.transportReady=true;return value}),
 onEvent:callback=>window.storm.runs.onEvent(event=>{if(event.type==='model.thinking.delta')counters.rawPackets++;callback(event)})
};
const disconnect=connectRunStreams(store,api,async()=>{counters.refreshes++});
let probe=null;let baseline=null;let typedNode=null;
function Body({sessionId}){
 const stream=useSessionRunStream(store,sessionId);counters.bodies[sessionId]++;
 return <section aria-label={sessionId}><output>{stream.thinking.length}</output><p>{stream.thinking.slice(-96)}</p></section>;
}
function Composer(){
 const [value,setValue]=useState('');
 return <label>Composer<input aria-label="Composer" value={value} onChange={event=>setValue(event.target.value)}/></label>;
}
function Interaction(){
 const [clicks,setClicks]=useState(0);
 return <button id="interaction" onClick={()=>{
  if(probe){probe.clicks++;probe.clickDelays.push(Math.max(0,performance.now()-probe.clickDue))}
  setClicks(value=>value+1);
 }}>Interaction {clicks}</button>;
}
function Shell(){
 counters.shell++;const running=useRunningSessions(store);
 useEffect(()=>{window.reactReady=true},[]);
 return <main><aside><strong>Running {running.size}</strong>{Array.from({length:32},(_,i)=><div key={i}>Conversation {i}</div>)}</aside>
 <article><h1>Run stream isolation fixture</h1><Body sessionId="session-a"/><Body sessionId="session-b"/><Body sessionId="unrelated"/><Composer/><Interaction/></article></main>;
}
createRoot(document.getElementById('app')).render(<Shell/>);
window.beginProbe=()=>{
 baseline=structuredClone(counters);typedNode=document.querySelector('input');
 probe={startedAt:performance.now(),heartbeats:[],lastBeat:performance.now(),clickDelays:[],clicks:0,clickDue:0,longTasks:[]};
 const current=probe;
 current.heartbeat=setInterval(()=>{const now=performance.now();current.heartbeats.push(Math.max(0,now-current.lastBeat-50));current.lastBeat=now},50);
 const click=()=>{
  current.clickDue=performance.now()+100;
  current.clickTimer=setTimeout(()=>{document.querySelector('#interaction').click();if(probe===current)click()},100);
 };click();
 if(typeof PerformanceObserver!=='undefined'){
  current.observer=new PerformanceObserver(list=>{for(const entry of list.getEntries())current.longTasks.push(entry.duration)});
  current.observer.observe({type:'longtask',buffered:false});
 }
};
window.readProgress=()=>({packets:counters.rawPackets,characters:sessions.map(id=>store.getSession(id).thinking.length),running:[...store.getRunning()]});
window.finishProbe=async()=>{
 const current=probe;probe=null;
 clearInterval(current.heartbeat);clearTimeout(current.clickTimer);current.observer?.disconnect();
 const percentile=(values,p)=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.min(sorted.length-1,Math.floor(sorted.length*p))]??0};
 const report={
  elapsedMs:performance.now()-current.startedAt,
  shellRenders:counters.shell-baseline.shell,
  bodyRenders:Object.fromEntries(Object.keys(counters.bodies).map(id=>[id,counters.bodies[id]-baseline.bodies[id]])),
  bodyNotifications:Object.fromEntries(Object.keys(counters.notifications).map(id=>[id,counters.notifications[id]-baseline.notifications[id]])),
  receivedPackets:counters.rawPackets-baseline.rawPackets,
  heartbeatSamples:current.heartbeats.length,
  maxHeartbeatDelayMs:Math.max(0,...current.heartbeats),
  p95HeartbeatDelayMs:percentile(current.heartbeats,.95),
  interactionSamples:current.clicks,
  maxInteractionDelayMs:Math.max(0,...current.clickDelays),
  p95InteractionDelayMs:percentile(current.clickDelays,.95),
  longTasks:current.longTasks.length,
  maxLongTaskMs:Math.max(0,...current.longTasks),
  composerValue:document.querySelector('input').value,
  composerNodePreserved:document.querySelector('input')===typedNode,
  refreshes:counters.refreshes-baseline.refreshes,
  sessions:[]
 };
 for(const sessionId of sessions){
  const text=store.getSession(sessionId).thinking;
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  report.sessions.push({sessionId,characters:text.length,sha256:Array.from(new Uint8Array(hash),value=>value.toString(16).padStart(2,'0')).join('')});
 }
 return report;
};
window.disposeFixture=()=>disconnect();
`,
  },
  bundle: true,
  format: "esm",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: join(temporary, "renderer.js"),
  jsx: "automatic",
});
await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><html><head><meta charset="utf-8"><title>Isolated stream fixture</title>
<style>body{font:14px system-ui;margin:0}main{display:flex;gap:20px;padding:20px}aside{width:150px}article{flex:1}section{height:100px;overflow:hidden;border-bottom:1px solid #ccc}input,button{display:block;margin-top:16px;padding:8px}p{overflow-wrap:anywhere}</style>
</head><body><div id="app"></div><script type="module" src="renderer.js"></script></body></html>`,
);
await writeFile(
  join(temporary, "main.cjs"),
  `const {app,BrowserWindow,ipcMain}=require('electron');
const {setTimeout:delay}=require('node:timers/promises');
app.setPath('userData',${JSON.stringify(join(temporary, "electron-data"))});
let win;let sequence=0;let streaming=false;let stopping=false;
const ids=${JSON.stringify(sessions)};
const send=value=>win.webContents.send('test:run-event',{...value,eventSequence:++sequence});
ipcMain.handle('test:run-list',()=>[]);
ipcMain.handle('test:run-lifecycle',()=>{
 for(const sessionId of ids)send({type:'run.started',sessionId,runId:'run-'+sessionId});
});
ipcMain.handle('test:run-storm',async()=>{
 if(streaming)throw Error('Storm already started');streaming=true;
 const startedAt=performance.now();let sent=0;let bursts=0;
 while(sent<${count}&&!stopping){
  const end=Math.min(${count},sent+${burstSize});
  while(sent<end){
   const sessionId=ids[sent%ids.length];
   send({type:'model.thinking.delta',sessionId,runId:'run-'+sessionId,delta:'packet-'+String(sent).padStart(6,'0')+' '});
   sent++;
  }
  bursts++;
  // Target the period rather than adding IPC serialization time to each pause.
  if(sent<${count})await delay(Math.max(0,startedAt+bursts*${intervalMs}-performance.now()));
 }
 return {sent,bursts,elapsedMs:performance.now()-startedAt};
});
app.on('before-quit',()=>{stopping=true});
app.whenReady().then(async()=>{
 win=new BrowserWindow({show:false,width:1000,height:800,webPreferences:{preload:${JSON.stringify(join(temporary, "preload.cjs"))},sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
 win.webContents.setFrameRate(60);
 await win.loadFile(${JSON.stringify(join(temporary, "index.html"))});
});`,
);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const electron = await _electron.launch({
  executablePath: require("electron"),
  args: [join(temporary, "main.cjs")],
  env,
  timeout: 30000,
});
let result;
try {
  const page = await electron.firstWindow();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.waitForFunction(() => window.reactReady && window.transportReady);
  await page.evaluate(() => window.storm.lifecycle());
  await expect(page.locator("aside strong")).toHaveText("Running 2");
  const draft = "Keep this typed composer draft while two sessions stream.";
  await page.getByRole("textbox", { name: "Composer" }).fill(draft);
  await page.evaluate(() => window.beginProbe());
  const sent = await page.evaluate(() => window.storm.start());
  await page.waitForFunction(
    ({ count, expected }) => {
      const progress = window.readProgress();
      return (
        progress.packets === count &&
        progress.characters.every((length, index) => length === expected[index])
      );
    },
    { count, expected: expected.map((item) => item.characters) },
    { timeout: 15000 },
  );
  // Read after React has committed the last coalesced session notifications.
  await expect(page.getByLabel(sessions[0]).locator("output")).toHaveText(
    String(expected[0].characters),
  );
  await expect(page.getByLabel(sessions[1]).locator("output")).toHaveText(
    String(expected[1].characters),
  );
  const metrics = await page.evaluate(() => window.finishProbe());
  result = {
    fixture: "hidden Electron IPC, lightweight React session bodies",
    count,
    burstSize,
    intervalMs,
    interactionBudgetMs,
    sent,
    ...metrics,
    pageErrors,
  };
  await writeFile(
    join(temporary, "summary.json"),
    JSON.stringify(result, null, 2),
  );
  assert.equal(sent.sent, count);
  assert.equal(metrics.receivedPackets, count);
  assert.equal(metrics.shellRenders, 0);
  assert.equal(metrics.bodyRenders.unrelated, 0);
  assert.equal(metrics.bodyNotifications.unrelated, 0);
  assert.equal(metrics.refreshes, 0);
  assert.equal(metrics.composerValue, draft);
  assert.equal(metrics.composerNodePreserved, true);
  assert.ok(metrics.heartbeatSamples > 50);
  assert.ok(metrics.interactionSamples > 20);
  assert.ok(
    metrics.maxHeartbeatDelayMs < interactionBudgetMs,
    JSON.stringify(result),
  );
  assert.ok(
    metrics.maxInteractionDelayMs < interactionBudgetMs,
    JSON.stringify(result),
  );
  for (const item of expected) {
    const actual = metrics.sessions.find(
      (entry) => entry.sessionId === item.sessionId,
    );
    assert.equal(actual.characters, item.characters);
    assert.equal(actual.sha256, item.sha256);
    assert.ok(metrics.bodyNotifications[item.sessionId] > 0);
    assert.ok(metrics.bodyNotifications[item.sessionId] < item.packets / 10);
    assert.ok(metrics.bodyRenders[item.sessionId] < item.packets / 10);
  }
  assert.deepEqual(pageErrors, []);
  await page.evaluate(() => window.disposeFixture());
  console.log(
    JSON.stringify(
      { summary: join(temporary, "summary.json"), ...result },
      null,
      2,
    ),
  );
} catch (error) {
  if (!result)
    await writeFile(
      join(temporary, "summary.json"),
      JSON.stringify({ error: String(error) }, null, 2),
    );
  throw error;
} finally {
  await electron.close();
}
