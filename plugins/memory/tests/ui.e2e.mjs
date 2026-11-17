import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";

// Real plugin components with an explicit simulated Yomni surface, no host edits.
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {MemoryPanel} from "./ui/index";
import {defaultConfig} from "./src/types";
const rows=["用户偏好深色主题，界面应保持紧凑。","当前项目使用 TypeScript，并统一采用公共 UI 组件。","中文文档放在工作区的共享文档目录。"].map((text,i)=>({id:String(i),text,document:"doc-"+i,date:"2026-10-24",type:"world",entities:i?["项目约定"]:["主题","界面"]}));
const initial={locale:"zh-CN",theme:{mode:"light"},slot:"panel",view:{children:[],data:{config:{...defaultConfig,configured:true},models:[{id:"profile/deepseek-flash",label:"deepseek-flash",provider:"DeepSeek"}],hasKey:false,status:"已连接",notice:"",pending:0,rows,total:3,query:"",offset:0}}};
function Fixture(){const [snapshot,set]=useState(initial); window.setTheme=mode=>set(s=>({...s,theme:{mode}}));window.calls=[]; return <MemoryPanel snapshot={snapshot} act={async(id,value)=>{window.calls.push({id,value});set(s=>({...s,view:{...s.view,data:{...s.view.data,...(id==="search"?{query:value}:id==="automatic"?{config:{...s.view.data.config,automatic:value==="true"}}:id==="source"?{source:{text:"我喜欢深色主题。请采用紧凑的桌面布局。",label:"主题与布局",truncated:true}}:id==="forget"?{rows:s.view.data.rows.filter(r=>r.document!==value),total:s.view.data.total-1}:{})}}}));}}/>;}
createRoot(document.getElementById("fixture")).render(<Fixture/>);
`,
  },
  bundle: true,
  format: "esm",
  write: false,
  outdir: "preview",
  jsx: "automatic",
  loader: { ".woff2": "dataurl", ".ttf": "dataurl" },
});
const js = bundle.outputFiles.find((file) => file.path.endsWith(".js"));
const css = bundle.outputFiles.find((file) => file.path.endsWith(".css"));
const server = createServer((req, res) => {
  res.setHeader(
    "Content-Type",
    req.url === "/"
      ? "text/html"
      : req.url === "/app.css"
        ? "text/css"
        : "text/javascript",
  );
  res.end(
    req.url === "/"
      ? '<meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="fixture"></div><script type="module" src="/app.js"></script>'
      : req.url === "/app.css"
        ? css.contents
        : js.contents,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({
  headless: true,
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
});
try {
  const page = await browser.newPage({ viewport: { width: 600, height: 780 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(page.getByRole("heading", { name: "项目记忆" })).toBeVisible();
  await expect(page.locator(".memory-list li")).toHaveCount(3);
  await mkdir("artifacts", { recursive: true });
  await page.screenshot({ path: "artifacts/memory-light.png" });
  await page.getByLabel("搜索项目记忆").fill("主题");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.locator("footer")).toContainText("相关记忆");
  await page
    .getByRole("button", { name: "查看来源", exact: true })
    .first()
    .click();
  await expect(page.getByRole("dialog")).toContainText("截断摘要");
  await page.getByRole("button", { name: "关闭", exact: true }).last().click();
  await page
    .getByRole("button", { name: "忘记这一来源", exact: true })
    .first()
    .click();
  await expect(page.getByRole("dialog")).toContainText("所有记忆都会删除");
  await page.getByRole("button", { name: "忘记", exact: true }).click();
  await expect(page.locator(".memory-list li")).toHaveCount(2);
  await page.evaluate(() => window.setTheme("dark"));
  await expect(page.locator("[data-theme=dark]").first()).toBeVisible();
  await page.screenshot({ path: "artifacts/memory-dark.png" });
  await page.getByRole("button", { name: "连接设置", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Yomni 已配置模型");
  const modelField = page.getByRole("combobox", { name: "用于整理记忆的模型" });
  await modelField.click();
  await expect(page.getByRole("listbox", { name: "用于整理记忆的模型" })).toBeVisible();
  await expect(page.getByRole("option", { name: /deepseek-flash/ }).locator(".yomni-model-brand-icon")).toBeVisible();
  await page.screenshot({ path: "artifacts/memory-settings-open.png" });
  await modelField.fill("deepseek");
  await page.getByRole("option", { name: /deepseek-flash/ }).click();
  await expect(modelField).toHaveAttribute("placeholder", "deepseek-flash");
  await expect(page.locator(".memory-model-choice .yomni-choice-leading-icon .yomni-model-brand-icon")).toBeVisible();
  await page.screenshot({ path: "artifacts/memory-settings.png" });
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.setViewportSize({ width: 400, height: 700 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  if (errors.length) throw Error(errors.join("\n"));
  console.log(
    "PASS: light/dark, search, source, deletion dialog, Yomni model selector, narrow layout (simulated Yomni bridge)",
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
