import { _electron as electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const root = resolve(import.meta.dirname, "../../../..");
const directory = resolve(root, "artifacts/task-center");
await mkdir(directory, { recursive: true });
await writeFile(
  resolve(directory, "fixture.html"),
  '<link rel="stylesheet" href="fixture.css"><div id="root"></div><script type="module" src="fixture.js"></script>',
);
await writeFile(
  resolve(directory, "fixture.tsx"),
  `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{UiProvider,TaskCenter}from'../../packages/ui/dist/index.js';import'../../packages/ui/dist/styles.css';
const initial=[{id:'secret-task-1',owner:'secret-plugin-id',sourceLabel:'语音输入',title:'下载语音模型',status:'running',binding:{projectId:'secret-project',sessionId:'secret-uuid'},projectLabel:'工作项目',sessionLabel:'语音笔记',cancellable:true,progress:{completed:134217728,total:268435456,unit:'bytes',message:'下载模型 · model.onnx'}},{id:'task-2',owner:'second-secret-plugin',sourceLabel:'知识库',title:'同步知识库',status:'running',binding:{},progress:{completed:1048576,unit:'bytes',message:'接收文件'}},{id:'done',owner:'secret-plugin-id',sourceLabel:'语音输入',title:'检查语音环境',status:'succeeded',binding:{},resultAvailable:true},{id:'failure',owner:'secret-plugin-id',sourceLabel:'语音输入',title:'安装失败',status:'failed',binding:{},error:{message:'RemoteHostError secret-stack'}}];
function App(){const[tasks,setTasks]=useState(initial),[theme,setTheme]=useState('dark');return<UiProvider theme={theme}><main style={{height:'100vh',background:'var(--yomni-page)',color:'var(--yomni-ink)'}}><button onClick={()=>setTheme(t=>t==='dark'?'light':'dark')}>Theme</button><button onClick={()=>setTasks(ts=>ts.map(t=>t.id==='secret-task-1'?{...t,progress:{...t.progress,completed:201326592}}:t))}>Advance</button><button onClick={()=>setTasks(ts=>ts.filter(t=>t.id!=='task-2'))}>Single</button><div style={{position:'absolute',left:8,bottom:20}}><TaskCenter tasks={tasks} onCancel={id=>{window.cancelled=id;setTasks(ts=>ts.map(t=>t.id===id?{...t,status:'cancelling'}:t))}} onDismiss={id=>setTasks(ts=>ts.filter(t=>t.id!==id))} onResult={async id=>({message:'准备完成'})}/></div></main></UiProvider>}createRoot(document.getElementById('root')).render(<App/>);document.body.style.margin='0';`,
);
await build({
  entryPoints: [resolve(directory, "fixture.tsx")],
  bundle: true,
  outfile: resolve(directory, "fixture.js"),
  format: "esm",
  platform: "browser",
  jsx: "automatic",
  loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
});
await writeFile(
  resolve(directory, "bootstrap.cjs"),
  `const{app,BrowserWindow}=require('electron');app.whenReady().then(()=>{globalThis.w=new BrowserWindow({width:760,height:620,show:false,webPreferences:{contextIsolation:true,backgroundThrottling:false}});w.loadURL(process.env.YOMNI_PREVIEW_URL)});app.on('window-all-closed',()=>app.quit());`,
);
const server = createServer(async (req, res) => {
  const name =
    new URL(req.url, "http://localhost").pathname.slice(1) || "fixture.html";
  if (!["fixture.html", "fixture.js", "fixture.css"].includes(name)) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader(
    "Content-Type",
    name.endsWith(".js")
      ? "text/javascript"
      : name.endsWith(".css")
        ? "text/css"
        : "text/html",
  );
  res.end(await readFile(resolve(directory, name)));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let app;
try {
  app = await electron.launch({
    args: [resolve(directory, "bootstrap.cjs")],
    env: {
      ...process.env,
      YOMNI_PREVIEW_URL:
        "http://127.0.0.1:" + server.address().port + "/fixture.html",
    },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const trigger = page.getByRole("button", { name: "后台任务", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const popup = page.getByRole("dialog", { name: "后台任务", exact: true });
  await expect(popup).toBeVisible();
  await expect(popup.locator("progress").first()).toHaveAttribute(
    "value",
    "50",
  );
  await expect(popup).toContainText("128 MB / 256 MB · 50%");
  await expect(popup.locator("progress").nth(1)).not.toHaveAttribute("value");
  await expect(popup).toContainText("1 MB");
  assert(
    !(await popup.innerText().then((s) => /secret-|RemoteHostError/.test(s))),
  );
  await page
    .getByRole("button", { name: "Advance", exact: true })
    .evaluate((e) => e.click());
  await expect(popup.locator("progress").first()).toHaveAttribute(
    "value",
    "75",
  );
  await expect(popup).toContainText("192 MB / 256 MB · 75%");
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(directory, "dark.png") });
  await page
    .getByRole("button", { name: "Single", exact: true })
    .evaluate((e) => e.click());
  await expect(trigger.locator("circle")).toHaveAttribute(
    "stroke-dasharray",
    "75 100",
  );
  await popup.getByRole("button", { name: "筛选任务", exact: true }).click();
  await popup.getByRole("combobox", { name: "状态", exact: true }).click();
  assert.equal(
    await page.locator(".yomni-select-content").evaluate((menu) => {
      const panel = document.querySelector(".yomni-task-center");
      return (
        Number(getComputedStyle(menu).zIndex) >
        Number(getComputedStyle(panel).zIndex)
      );
    }),
    true,
    "The status menu must paint above the task popup, even while the popup ignores pointer events",
  );
  assert.equal(
    await page.getByRole("option").evaluateAll((options) =>
      options.every((option) => {
        const rect = option.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > innerHeight) return true;
        return option.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        );
      }),
    ),
    true,
    "Every visible status option must be above the task popup and receive pointer hits",
  );
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(7);
  await page.waitForTimeout(150);
  await page.screenshot({ path: resolve(directory, "status-menu.png") });
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(
    popup.getByRole("combobox", { name: "状态", exact: true }),
  ).toContainText("全部状态");
  await expect(popup).toBeVisible();
  await popup.getByRole("combobox", { name: "来源", exact: true }).click();
  await page.getByRole("option", { name: "语音输入", exact: true }).click();
  await expect(popup).not.toContainText("同步知识库");
  await expect(popup).not.toContainText("secret");
  await popup.getByRole("button", { name: /已完成记录/ }).click();
  await expect(popup).toContainText("检查语音环境");
  await popup
    .getByRole("button", { name: "检查语音环境", exact: true })
    .click();
  await popup.getByRole("button", { name: "查看结果", exact: true }).click();
  await expect(popup).toContainText("准备完成");
  await popup
    .getByRole("button", { name: "移除检查语音环境", exact: true })
    .click();
  await expect(popup).not.toContainText("检查语音环境");
  await popup
    .getByRole("button", { name: "取消下载语音模型", exact: true })
    .click();
  assert.equal(await page.evaluate(() => window.cancelled), "secret-task-1");
  await expect(
    popup.getByRole("button", { name: "取消下载语音模型", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await trigger.click();
  await expect(popup).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await popup
    .getByRole("button", { name: "关闭任务列表", exact: true })
    .hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  assert.equal(
    await tooltip.evaluate(
      (element) =>
        Number(getComputedStyle(element).zIndex) >
        Number(
          getComputedStyle(document.querySelector(".yomni-task-center")).zIndex,
        ),
    ),
    true,
  );
  await page.screenshot({ path: resolve(directory, "light.png") });
  await page.setViewportSize({ width: 340, height: 540 });
  await expect
    .poll(async () => {
      const b = await popup.boundingBox();
      return (
        b.x >= 0 && b.x + b.width <= 340 && b.y >= 0 && b.y + b.height <= 540
      );
    })
    .toBe(true);
  assert.equal(
    await popup.evaluate((e) => e.scrollWidth > e.clientWidth),
    false,
  );
  await page.screenshot({ path: resolve(directory, "narrow.png") });
  await popup.getByRole("combobox", { name: "状态", exact: true }).click();
  const narrowMenu = page.locator(".yomni-select-content");
  await expect(narrowMenu).toBeVisible();
  assert.equal(
    await narrowMenu.evaluate(
      (menu) =>
        Number(getComputedStyle(menu).zIndex) >
        Number(
          getComputedStyle(document.querySelector(".yomni-task-center")).zIndex,
        ),
    ),
    true,
  );
  await expect(narrowMenu).toHaveCSS(
    "color",
    await page
      .locator(".yomni-task-center")
      .evaluate((element) => getComputedStyle(element).color),
  );
  await page.screenshot({ path: resolve(directory, "narrow-menu.png") });
  await page.keyboard.press("Escape");
  await expect(popup).toBeVisible();
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real/unknown progress, live update, single-task ring, privacy, filters, history/results/dismiss, cancellation, Enter/Escape, light/dark and narrow viewport.",
  );
} finally {
  await app?.close();
  await new Promise((r) => server.close(r));
}
