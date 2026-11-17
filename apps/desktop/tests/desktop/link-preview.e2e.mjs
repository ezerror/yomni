import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";

// Exercise the shipped shared component in Yomni's own Electron/Chromium version.
const root = resolve(import.meta.dirname, "../../../..");
const directory = resolve(root, "artifacts/link-preview");
await mkdir(directory, { recursive: true });
await writeFile(
  resolve(directory, "index.html"),
  '<link rel="stylesheet" href="./fixture.css"><div id="root"></div><script type="module" src="./fixture.js"></script>',
);
await writeFile(
  resolve(directory, "fixture.tsx"),
  `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {UiProvider} from '../../packages/ui/dist/provider.js';import {LinkPreview} from '../../packages/ui/dist/link-preview.js';
import '../../packages/ui/dist/styles.css';
let loads=0;window.previewLoads=()=>loads;
const load=async(url)=>{loads++;await new Promise(r=>setTimeout(r,120));if(url.includes('offline'))throw Error('Offline');return {url,site:'Example Journal',title:'A closer look at links / 链接预览',description:'Read a short summary before opening the page. 打开网页之前，先了解内容。',...(url.includes('broken')?{image:'https://example.com/missing-cover.png'}:{})}};
function App(){const[theme,setTheme]=useState('dark');return <UiProvider theme={theme}><main style={{height:'100vh',padding:40,background:'var(--yomni-page)',color:'var(--yomni-ink)'}}><button onClick={()=>setTheme(t=>t==='dark'?'light':'dark')}>Theme</button><p style={{marginTop:180}}>Learn more in <LinkPreview href="https://example.com/article" load={load} onOpen={()=>{window.previewCardClicks=(window.previewCardClicks||0)+1}}><a href="https://example.com/article" onClick={e=>{e.preventDefault();window.previewClicks=(window.previewClicks||0)+1}}>the article 中文</a></LinkPreview>.</p><p><LinkPreview href="https://offline.example.com" load={load} onOpen={()=>{window.previewCardClicks=(window.previewCardClicks||0)+1}}><a href="https://offline.example.com" onClick={e=>e.preventDefault()}>Offline</a></LinkPreview></p><p><LinkPreview href="https://broken.example.com" load={load} onOpen={()=>{window.previewCardClicks=(window.previewCardClicks||0)+1}}><a href="https://broken.example.com" onClick={e=>e.preventDefault()}>Broken image</a></LinkPreview></p></main></UiProvider>}
createRoot(document.getElementById('root')).render(<App/>);document.body.style.margin='0';
`,
);
await writeFile(
  resolve(directory, "bootstrap.cjs"),
  `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const w=globalThis.previewWindow=new BrowserWindow({width:760,height:620,show:false,webPreferences:{contextIsolation:true}});w.loadURL(process.env.YOMNI_PREVIEW_URL)});app.on('window-all-closed',()=>app.quit());`,
);
console.log("Bundling preview fixture");
await build({
  entryPoints: [resolve(directory, "fixture.tsx")],
  bundle: true,
  outfile: resolve(directory, "fixture.js"),
  format: "esm",
  platform: "browser",
  jsx: "automatic",
  loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
});
const server = createServer(async (request, response) => {
  const name =
    new URL(request.url, "http://localhost").pathname.split("/").at(-1) ||
    "index.html";
  if (!["index.html", "fixture.js", "fixture.css"].includes(name)) {
    response.writeHead(404).end();
    return;
  }
  response.setHeader(
    "Content-Type",
    name.endsWith(".js")
      ? "text/javascript"
      : name.endsWith(".css")
        ? "text/css"
        : "text/html",
  );
  response.end(await readFile(resolve(directory, name)));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let application;
try {
  const port = server.address().port;
  console.log("Launching preview fixture", port);
  application = await electron.launch({
    args: [resolve(directory, "bootstrap.cjs")],
    env: {
      ...process.env,
      YOMNI_PREVIEW_URL: `http://127.0.0.1:${port}/artifacts/link-preview/index.html`,
    },
  });
  console.log("Electron connected");
  const page = await application.firstWindow({ timeout: 30000 });
  console.log("Preview window loaded");
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("https://**/*", (route) => route.abort());
  const link = page.getByRole("link", { name: "the article 中文" });
  await expect(link).toBeVisible();
  assert.equal(
    await page.evaluate(() => window.previewLoads()),
    0,
    "No background requests before hover",
  );
  await link.hover();
  const card = page.locator(".yomni-link-preview");
  await expect(card).toContainText("A closer look at links");
  await card.hover();
  await page.waitForTimeout(250);
  await expect(card).toBeVisible();
  await page.screenshot({
    path: resolve(directory, "dark.png"),
    animations: "disabled",
  });
  await card.locator(".yomni-link-preview-title").click();
  assert.equal(
    await page.evaluate(() => window.previewCardClicks || 0),
    0,
    "Card text does not navigate",
  );
  await expect(card).toBeVisible();
  await card.locator(".yomni-link-preview-open").click();
  assert.equal(
    await page.evaluate(() => window.previewCardClicks),
    1,
    "Arrow opens through host navigation",
  );
  await expect(card).toBeHidden();
  await link.focus();
  await expect(card).toBeVisible();
  await card.locator(".yomni-link-preview-open").focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => window.previewCardClicks),
    2,
    "Card supports keyboard activation",
  );
  await expect(card).toBeHidden();
  await link.focus();
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await link.click();
  assert.equal(
    await page.evaluate(() => window.previewClicks),
    1,
    "Original link click preserved",
  );
  await page.getByRole("button", { name: "Theme" }).click();
  await link.hover();
  await expect(card).toBeVisible();
  await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.screenshot({
    path: resolve(directory, "light.png"),
    animations: "disabled",
  });
  await page.getByRole("link", { name: "Offline", exact: true }).hover();
  await expect(card).toContainText("offline.example.com");
  await expect(card.locator('[aria-busy="false"]')).toBeVisible();
  await page.getByRole("link", { name: "Broken image" }).hover();
  await expect(card).toContainText("A closer look");
  await expect(card.locator(".yomni-link-preview-cover")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await page.setViewportSize({ width: 340, height: 600 });
  await link.hover();
  await expect(card).toBeVisible();
  const bounds = await card.boundingBox();
  assert(
    bounds.x >= 0 && bounds.x + bounds.width <= 340,
    "Card stays in narrow viewport",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: lazy hover, card pointer travel, focus, Escape, original click, light/dark, offline, broken cover and viewport collision.",
  );
} finally {
  await application?.close();
  await new Promise((resolve) => server.close(resolve));
}
