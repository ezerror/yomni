import { _electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  copyFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "../..");
const artifacts = join(root, "artifacts/render-performance");
await mkdir(artifacts, { recursive: true });
const temporary = await mkdtemp(join(artifacts, "run-"));
let content = Array.from(
  { length: 450 },
  (_, i) =>
    `Paragraph ${i}. Examine rendering performance, preserving **formatting**, $x^2$, and [links](https://example.com).\n\n\`\`\`typescript\nconst result${i} = ${i};\n\`\`\`\n\n`,
).join("");
if (process.env.YOMNI_PERF_CONVERSATION ?? process.env.PAL_PERF_CONVERSATION) {
  const conversation = JSON.parse(
    await readFile(
      process.env.YOMNI_PERF_CONVERSATION ?? process.env.PAL_PERF_CONVERSATION,
      "utf8",
    ),
  );
  content = conversation.messages.reduce(
    (longest, message) =>
      (message.thinking?.length ?? 0) > longest.length
        ? message.thinking
        : longest,
    "",
  );
}
await writeFile(join(temporary, "fixture.json"), JSON.stringify(content));
const testPlugin = {
  name: "performance-fixture",
  setup(b) {
    b.onResolve({ filter: /^@yomni\/ui(?:\/|$)/ }, ({ path }) => {
      const suffix = path.slice("@yomni/ui".length);
      if (suffix.endsWith(".css"))
        return {
          path: resolve(root, "../../packages/ui/dist", suffix.slice(1)),
        };
      const base = resolve(
        root,
        "../../packages/ui/src",
        suffix ? suffix.slice(1) : "index",
      );
      return { path: existsSync(base + ".tsx") ? base + ".tsx" : base + ".ts" };
    });
    if (
      (process.env.YOMNI_PERF_BASELINE ?? process.env.PAL_PERF_BASELINE) === "1"
    )
      b.onLoad(
        {
          filter:
            /[/\\](?:MessageMarkdown|agent-activity|agent-disclosure|message-scroller)\.tsx$/,
        },
        ({ path }) => ({
          contents: execFileSync(
            "git",
            [
              "show",
              "HEAD:" +
                path
                  .slice(resolve(root, "../..").length + 1)
                  .replaceAll("\\", "/"),
            ],
            { cwd: root, encoding: "utf8", windowsHide: true },
          ),
          loader: "tsx",
          resolveDir: resolve(path, ".."),
        }),
      );
    b.onResolve(
      { filter: /\/panels\/PreviewLink$|\/MarkdownImage$/ },
      ({ path }) => ({ path, namespace: "perf-mock" }),
    );
    b.onLoad({ filter: /.*/, namespace: "perf-mock" }, ({ path }) => ({
      contents: path.endsWith("MarkdownImage")
        ? `export const isLocalImage=()=>false;export const MarkdownImage=()=>null;`
        : `import React from 'react';export const PreviewLink=({children,href})=>React.createElement('a',{href},children);`,
      loader: "jsx",
      resolveDir: root,
    }));
    b.onLoad({ filter: /markdown-worker-client\.ts$/ }, async ({ path }) => ({
      contents: (await readFile(path, "utf8")).replace(
        "./markdown.worker.ts",
        "./markdown.worker.js",
      ),
      loader: "ts",
    }));
  },
};
const options = {
  bundle: true,
  format: "esm",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
  plugins: [testPlugin],
};
await build({
  ...options,
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';
import{AgentReasoning,AgentActivity,MessageScroller}from'@yomni/ui';
import{MessageMarkdown}from'./../../plugins/workbench/src/frontend/features/chat/MessageMarkdown';
import '@yomni/ui/styles.css';import './../../plugins/workbench/src/frontend/features/chat/messages.css';
import i18next from'i18next';import{initReactI18next}from'react-i18next';
i18next.use(initReactI18next).init({lng:'en',resources:{},initImmediate:false});
let set;let full;window.done=false;window.samples=[];window.longTasks=[];window.layoutReads=0;window.selectorReads=0;
const getRect=Element.prototype.getBoundingClientRect;Element.prototype.getBoundingClientRect=function(){window.layoutReads++;return getRect.call(this)};
const query=Element.prototype.querySelectorAll;Element.prototype.querySelectorAll=function(s){window.selectorReads++;return query.call(this,s)};
new PerformanceObserver(list=>window.longTasks.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration})))).observe({type:'longtask',buffered:false});
let previous=performance.now();function frame(now){window.samples.push(now-previous);previous=now;requestAnimationFrame(frame)}requestAnimationFrame(frame);window.heartbeat=[];let previousBeat=performance.now();setInterval(()=>{const now=performance.now();window.heartbeat.push(Math.max(0,now-previousBeat-16));previousBeat=now},16);
function App(){const [state,update]=useState({content:'',live:false,key:0});set=update;return <><input id="composer" aria-label="Composer"/><MessageScroller navigation="rail" busy={state.live} style={{height:650}}><article data-message-id="reasoning" data-message-role="assistant"><AgentReasoning key={state.key} title="Thought" running={state.live} defaultOpen={false} content={<div className="markdown"><MessageMarkdown content={state.content} live={state.live}/></div>}/></article></MessageScroller></>}
const root=createRoot(document.getElementById('app'));root.render(<App/>);
window.showContent=content=>flushSync(()=>set(previous=>({...previous,content,live:false})));
window.disclosureCheck=()=>root.render(<AgentActivity label="Process" status="running" defaultOpen><AgentReasoning title="Thought" defaultOpen content={<p id="reasoning-body">Reasoning body</p>}/><input id="tool-input" defaultValue="Keep tool state"/></AgentActivity>);
fetch('./fixture.json').then(r=>r.json()).then(v=>{full=v;set({content:v,live:false,key:0});window.ready=true;});
window.resetMetrics=()=>{window.samples=[];window.heartbeat=[];window.longTasks=[];window.layoutReads=0;window.selectorReads=0;};
let streamKey=0;window.stream=()=>{window.done=false;const key=++streamKey;let length=0;const started=performance.now();flushSync(()=>set({content:'',live:true,key}));const timer=setInterval(()=>{length=Math.min(full.length,length+1600);set({content:full.slice(0,length),live:true,key});if(length===full.length){clearInterval(timer);set({content:full,live:false,key});window.done=true;window.streamMs=performance.now()-started;}},20);};
window.metrics=()=>({chars:full.length,streamMs:window.streamMs,longTasks:window.longTasks.length,longestTask:Math.max(0,...window.longTasks.map(t=>t.duration)),blockedMs:window.longTasks.reduce((n,t)=>n+Math.max(0,t.duration-50),0),maxHeartbeatDelay:Math.max(0,...window.heartbeat),maxFrameMs:Math.max(0,...window.samples),slowFrames:window.samples.filter(n=>n>50).length,layoutReads:window.layoutReads,selectorReads:window.selectorReads,nodes:document.querySelectorAll('*').length});
`,
  },
  outfile: join(temporary, "renderer.js"),
});
if (
  (process.env.YOMNI_PERF_PRODUCTION_WORKER ??
    process.env.PAL_PERF_PRODUCTION_WORKER) === "1"
) {
  const assets = join(root, "../../plugins/workbench/dist/ui/assets");
  const name = (await readdir(assets)).find((name) =>
    /^markdown\.worker-.*\.js$/.test(name),
  );
  assert.ok(name, "Build the desktop before testing the production worker");
  await copyFile(join(assets, name), join(temporary, "markdown.worker.js"));
} else
  try {
    await readFile(
      join(
        root,
        "../../plugins/workbench/src/frontend/features/chat/markdown.worker.ts",
      ),
    );
    await build({
      ...options,
      conditions: ["worker"],
      entryPoints: [
        join(
          root,
          "../../plugins/workbench/src/frontend/features/chat/markdown.worker.ts",
        ),
      ],
      outfile: join(temporary, "markdown.worker.js"),
    });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:"><link rel="stylesheet" href="renderer.css"><style>body{margin:20px;font:14px sans-serif}#composer{position:fixed;right:10px;top:10px;z-index:99}.mu-message-scroller{width:1000px}.mu-message-scroller-viewport{height:650px}</style></head><body><div id="app"></div><script type="module" src="renderer.js"></script></body></html>`,
);
await writeFile(
  join(temporary, "main.cjs"),
  `const{app,BrowserWindow}=require('electron');app.commandLine.appendSwitch('disable-renderer-backgrounding');app.commandLine.appendSwitch('disable-background-timer-throttling');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:1280,height:850,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});w.webContents.setFrameRate(60);w.loadFile(${JSON.stringify(join(temporary, "index.html"))});});`,
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const electron = await _electron.launch({
  executablePath: require("electron"),
  args: [join(temporary, "main.cjs")],
  env,
  timeout: 30000,
});
try {
  const page = await electron.firstWindow();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (["warning", "error"].includes(m.type()))
      console.log(m.type(), m.text());
  });
  await page.waitForFunction(() => window.ready);
  await expect(
    page.getByRole("button", { name: "Thought", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.resetMetrics());
  const before = Date.now();
  await page.getByRole("button", { name: "Thought", exact: true }).click();
  await expect
    .poll(
      () => page.locator(".markdown").evaluate((el) => el.textContent.length),
      { timeout: 30000 },
    )
    .toBeGreaterThan(content.length / 2);
  if (
    (process.env.YOMNI_PERF_BASELINE ?? process.env.PAL_PERF_BASELINE) !== "1"
  )
    await expect(page.locator(".markdown-document")).toHaveAttribute(
      "aria-busy",
      "false",
      { timeout: 30000 },
    );
  const openMs = Date.now() - before;
  await page.evaluate(
    () =>
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  const expanded = await page.evaluate(() => window.metrics());
  if ((process.env.YOMNI_PERF_ASSERT ?? process.env.PAL_PERF_ASSERT) === "1") {
    await expect(page.locator(".markdown-document")).toBeVisible();
    await expect(page.locator(".markdown-plain-fallback")).toHaveCount(0);
    await expect(page.locator(".markdown-code").first()).toBeVisible();
    assert.ok((await page.locator(".hljs-keyword").count()) > 0);
  }
  await page.getByRole("button", { name: "Thought", exact: true }).click();
  await page.evaluate(() => window.resetMetrics());
  await page.evaluate(() => window.stream());
  // Expand then close once so the test catches retained, hidden Markdown work.
  await page.getByRole("button", { name: "Thought", exact: true }).click();
  await page.getByRole("button", { name: "Thought", exact: true }).click();
  await page.locator("#composer").fill("Input stays responsive");
  await page.waitForFunction(() => window.done, {}, { timeout: 60000 });
  await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
  const collapsedStream = await page.evaluate(() => window.metrics());
  if ((process.env.YOMNI_PERF_ASSERT ?? process.env.PAL_PERF_ASSERT) === "1")
    await expect(page.locator(".markdown")).toHaveCount(0);
  await page.evaluate(() => window.resetMetrics());
  await page.getByRole("button", { name: "Thought", exact: true }).click();
  await expect
    .poll(
      () => page.locator(".markdown").evaluate((el) => el.textContent.length),
      { timeout: 30000 },
    )
    .toBeGreaterThan(content.length / 2);
  await page.evaluate(() => {
    const view = document.querySelector(".mu-message-scroller-viewport");
    let n = 0;
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        view.scrollTop = (++n % 2) * 2000;
        if (n === 20) {
          clearInterval(timer);
          resolve();
        }
      }, 20);
    });
  });
  const scrolling = await page.evaluate(() => window.metrics());
  await page.evaluate(() => window.resetMetrics());
  await page.evaluate(() => window.stream());
  await page.getByRole("button", { name: "Thought", exact: true }).click();
  await page.waitForFunction(() => window.done, {}, { timeout: 60000 });
  await expect
    .poll(
      () => page.locator(".markdown").evaluate((el) => el.textContent.length),
      { timeout: 30000 },
    )
    .toBeGreaterThan(content.length / 2);
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  if (
    (process.env.YOMNI_PERF_BASELINE ?? process.env.PAL_PERF_BASELINE) !== "1"
  )
    await expect(page.locator(".markdown-document")).toHaveAttribute(
      "aria-busy",
      "false",
      { timeout: 30000 },
    );
  const expandedStream = await page.evaluate(() => window.metrics());
  const report = {
    openMs,
    expanded,
    collapsedStream,
    scrolling,
    expandedStream,
    errors,
  };
  console.log(JSON.stringify(report, null, 2));
  await writeFile(
    join(
      artifacts,
      (process.env.YOMNI_PERF_LABEL ?? process.env.PAL_PERF_LABEL ?? "latest") +
        ".json",
    ),
    JSON.stringify(report, null, 2),
  );
  assert.deepEqual(errors, []);
  if ((process.env.YOMNI_PERF_ASSERT ?? process.env.PAL_PERF_ASSERT) === "1") {
    assert.ok(
      expanded.longestTask < 250,
      "Opening reasoning must not monopolize the main thread",
    );
    assert.ok(
      collapsedStream.longestTask < 100,
      "Collapsed streaming must stay responsive",
    );
  }
  if (
    (process.env.YOMNI_PERF_BASELINE ?? process.env.PAL_PERF_BASELINE) !== "1"
  ) {
    const stable =
      "A **stable** paragraph.\n\n".repeat(100) + "[Deferred link][target]";
    await page.evaluate((content) => window.showContent(content), stable);
    await expect(page.locator(".markdown-document")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    await page.evaluate(
      () =>
        (window.firstBlock = document.querySelector(".markdown-render-block")),
    );
    await page.evaluate(
      (content) => window.showContent(content),
      stable +
        "\n\n[target]: https://example.com\n\n[Unsafe](javascript:alert%281%29)",
    );
    await expect(page.locator(".markdown-document")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    assert.equal(
      await page.evaluate(
        () =>
          window.firstBlock ===
          document.querySelector(".markdown-render-block"),
      ),
      true,
      "Stable block DOM must survive appended definitions",
    );
    await expect(
      page.getByRole("link", { name: "Deferred link" }),
    ).toHaveAttribute("href", "https://example.com");
    await expect(page.getByRole("link", { name: "Unsafe" })).toHaveAttribute(
      "href",
      "",
    );
    await page.evaluate(() => window.disclosureCheck());
    await expect(page.locator("#reasoning-body")).toBeVisible();
    await page.evaluate(
      () => (window.toolInput = document.querySelector("#tool-input")),
    );
    await page.getByRole("button", { name: "Process", exact: true }).click();
    await expect(page.locator("#reasoning-body")).toHaveCount(0);
    await page.getByRole("button", { name: "Process", exact: true }).click();
    await expect(page.locator("#reasoning-body")).toBeVisible();
    assert.equal(
      await page.evaluate(
        () => window.toolInput === document.querySelector("#tool-input"),
      ),
      true,
      "Tool inputs stay mounted while reasoning unmounts",
    );
    await expect(page.locator("#tool-input")).toHaveValue("Keep tool state");
  }
} finally {
  await electron.close();
}
