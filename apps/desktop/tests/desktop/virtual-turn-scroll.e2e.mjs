import { _electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "../..");
const artifacts = join(root, "artifacts/render-performance");
await mkdir(artifacts, { recursive: true });
const temporary = await mkdtemp(join(artifacts, "virtual-scroll-"));
const baseline =
  (process.env.YOMNI_VIRTUAL_SCROLL_BASELINE ??
    process.env.YOMNI_VIRTUAL_SCROLL_BASELINE) === "1";
const count = 160;
const sample =
  "\n\nA paragraph with **formatted text** and details.\n\n```typescript\nconst value = 42;\n```\n\n";
await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
import React,{memo,useEffect,useState}from'react';import{createRoot}from'react-dom/client';
import{VirtualTurn}from'./../../plugins/workbench/src/frontend/features/chat/VirtualTurn';
import{MessageMarkdown}from'./../../plugins/workbench/src/frontend/features/chat/MessageMarkdown';
import{MessageScroller}from'../../packages/ui/src/message-scroller';
import i18next from'i18next';import{initReactI18next}from'react-i18next';
import '../../packages/ui/src/message-scroller.css';import './../../plugins/workbench/src/frontend/features/chat/messages.css';
i18next.use(initReactI18next).init({lng:'en',resources:{},initImmediate:false});
window.errors=[];window.tasks=[];window.frames=[];window.mounts=0;window.unmounts=0;window.perFrameMounts=[];let frameMounts=0;
new PerformanceObserver(list=>window.tasks.push(...list.getEntries().map(e=>e.duration))).observe({type:'longtask'});
let last=performance.now();function frame(now){window.frames.push(now-last);last=now;window.perFrameMounts.push(frameMounts);frameMounts=0;requestAnimationFrame(frame)}requestAnimationFrame(frame);
const Body=memo(function Body({index}){const[value,setValue]=useState('kept');useEffect(()=>{window.mounts++;frameMounts++;return()=>window.unmounts++},[]);return <div className="body markdown" id={'body-'+index}><MessageMarkdown content={('### Answer '+index+${JSON.stringify(sample)}).repeat(12)}/><input aria-label={'Value '+index} value={value} onChange={e=>setValue(e.target.value)}/></div>});
const root=createRoot(document.getElementById('app'));root.render(<MessageScroller followOutput={false} navigation="rail"><>{Array.from({length:${count}},(_,i)=><section id={'turn-'+i} key={i}><article data-message-id={'user-'+i} data-message-role="user"><p>Question {i}</p></article><VirtualTurn estimate={260} initialVisible={i>=${count}-4} pinned={i===${count}-1}><Body index={i}/></VirtualTurn></section>)}</></MessageScroller>);
window.warmCheck=()=>root.render(<MessageScroller key="warm" followOutput={false}><div style={{height:3000}}/><VirtualTurn estimate={260} initialVisible={false} pinned={false}><Body index={999}/></VirtualTurn><div style={{height:3000}}/></MessageScroller>);
window.resetMetrics=()=>{window.tasks=[];window.frames=[];window.mounts=0;window.unmounts=0;window.perFrameMounts=[];};
window.sweep=async()=>{const view=document.querySelector('.yomni-message-scroller-viewport');view.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}));for(const direction of[-1,1,-1])for(let i=0;i<90;i++){view.scrollTop+=450*direction;await new Promise(requestAnimationFrame)}await new Promise(r=>setTimeout(r,350));};
window.metrics=()=>({mounts:window.mounts,unmounts:window.unmounts,mounted:document.querySelectorAll('.body').length,longTasks:window.tasks.length,longestTask:Math.max(0,...window.tasks),maxFrameMs:Math.max(0,...window.frames),maxMountsPerFrame:Math.max(0,...window.perFrameMounts),p95FrameMs:[...window.frames].sort((a,b)=>a-b)[Math.floor(window.frames.length*.95)]});
`,
  },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
  outfile: join(temporary, "renderer.js"),
  plugins: [
    {
      name: "virtual-scroll-fixture",
      setup(b) {
        if (baseline)
          b.onLoad({ filter: /[/\\]VirtualTurn\.tsx$/ }, () => ({
            contents: execFileSync(
              "git",
              [
                "show",
                "HEAD:plugins/workbench/src/frontend/features/chat/VirtualTurn.tsx",
              ],
              { cwd: root, encoding: "utf8", windowsHide: true },
            ),
            loader: "tsx",
          }));
        b.onResolve({ filter: /^@yomni\/ui(?:\/|$)/ }, ({ path }) => {
          const suffix = path.slice("@yomni/ui".length);
          return {
            path: resolve(
              root,
              "../../packages/ui/dist",
              suffix
                ? suffix.slice(1) + (suffix.endsWith(".css") ? "" : ".js")
                : "index.js",
            ),
          };
        });
        b.onResolve(
          { filter: /\/panels\/PreviewLink$|\/MarkdownImage$/ },
          ({ path }) => ({ path, namespace: "scroll-mock" }),
        );
        b.onLoad({ filter: /.*/, namespace: "scroll-mock" }, ({ path }) => ({
          contents: path.endsWith("MarkdownImage")
            ? "export const isLocalImage=()=>false;export const MarkdownImage=()=>null;"
            : "import React from'react';export const PreviewLink=({children,href})=>React.createElement('a',{href},children);",
          loader: "jsx",
          resolveDir: root,
        }));
      },
    },
  ],
});
await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><html><head><link rel="stylesheet" href="renderer.css"><style>body{margin:0;font:14px/1.5 Arial;--yomni-soft:#eee;--yomni-ink:#222;--yomni-muted:#666;--yomni-line:#ddd}#app{width:900px;height:650px}section>article{padding:10px;font-weight:bold}.body{padding:10px}.markdown-code{margin:12px 0}input{height:24px}p{margin:0 0 12px}</style></head><body><div id="app"></div><script type="module" src="renderer.js"></script></body></html>`,
);
await writeFile(
  join(temporary, "main.cjs"),
  `const{app,BrowserWindow}=require('electron');app.commandLine.appendSwitch('disable-renderer-backgrounding');app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:1100,height:800,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:true,backgroundThrottling:false}});w.webContents.setFrameRate(60);await w.loadFile(${JSON.stringify(join(temporary, "index.html"))});});`,
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({
  executablePath: require("electron"),
  args: [join(temporary, "main.cjs")],
  env,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const viewport = page.locator(".yomni-message-scroller-viewport");
  await expect(page.locator("#body-159")).toBeAttached();
  await viewport.evaluate((view) => (view.scrollTop = view.scrollHeight));
  await page.waitForTimeout(700);
  await page.evaluate(() => window.resetMetrics());
  await page.evaluate(() => window.sweep());
  const metrics = await page.evaluate(() => window.metrics());
  const report = {
    mode: baseline ? "baseline" : "optimized",
    turns: count,
    ...metrics,
    errors,
  };
  if (!baseline) {
    await viewport.evaluate((view) => (view.scrollTop = 0));
    await expect(page.locator("#body-0")).toBeVisible({ timeout: 15000 });
    await page.locator("#turn-60").evaluate((node) => node.scrollIntoView());
    await expect(page.locator("#body-60")).toBeVisible({ timeout: 15000 });
    await page.getByRole("textbox", { name: "Value 60" }).fill("edited state");
    await viewport.evaluate((view) => (view.scrollTop = view.scrollHeight));
    await page.waitForTimeout(400);
    await page.locator("#turn-60").evaluate((node) => node.scrollIntoView());
    await expect(page.getByRole("textbox", { name: "Value 60" })).toHaveValue(
      "edited state",
    );
  }
  await page.evaluate(() => window.warmCheck());
  await viewport.evaluate((view) => {
    view.scrollTop = 3000;
    view.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
  });
  await expect(page.locator("#body-999")).toBeVisible({ timeout: 10000 });
  await page.evaluate(
    () => (window.warmNode = document.querySelector("#body-999")),
  );
  await viewport.evaluate((view) => {
    const row = document.querySelector("#body-999").parentElement;
    view.scrollTop +=
      row.getBoundingClientRect().bottom -
      view.getBoundingClientRect().top +
      1300;
  });
  await page.waitForTimeout(350);
  report.retainedJustOutsidePreload =
    (await page.locator("#body-999").count()) === 1;
  await viewport.evaluate((view) => (view.scrollTop -= 700));
  await expect(page.locator("#body-999")).toBeAttached({ timeout: 10000 });
  report.sameNodeOnDirectionReversal = await page.evaluate(
    () => window.warmNode === document.querySelector("#body-999"),
  );
  if (!baseline) {
    assert.equal(report.retainedJustOutsidePreload, true);
    assert.equal(report.sameNodeOnDirectionReversal, true);
  }
  await writeFile(
    join(
      artifacts,
      baseline ? "virtual-scroll-before.json" : "virtual-scroll-after.json",
    ),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
  if (!baseline) {
    assert.ok(metrics.mounted < 45, JSON.stringify(metrics));
    assert.ok(
      metrics.maxMountsPerFrame <= 4,
      "Preloading must not mount a large burst in one frame",
    );
    assert.ok(
      metrics.longestTask < 150,
      "Upward scrolling must not synchronously mount a large batch",
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    baseline
      ? "Baseline history and edge replacement captured."
      : "PASS: bounded virtual history, upward/backtracking scroll, navigation, and retained edited input.",
  );
} finally {
  await app.close();
}
