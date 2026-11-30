// Optional browser integration check; uses the adjacent host's existing Playwright.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(resolve(root, "package.json"));
const { build } = require("esbuild");
const { chromium } = createRequire(
  resolve(root, "../../apps/desktop/package.json"),
)("playwright");
const bundle = await build({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
      import {MediaPreview} from './ui/MediaPreview';
      import {PagedTextPreview} from './ui/PagedTextPreview';
      import {HtmlPreview,NotebookPreview} from './ui/RichTextPreview';
      const root=createRoot(document.getElementById('root'));
      window.showMedia=(source,visible=true,locale='zh-CN')=>root.render(React.createElement(MediaPreview,{kind:'video',source,visible,locale}));
      window.showText=()=>root.render(React.createElement(PagedTextPreview,{file:{path:'large.txt',content:'first page',size:12*1024*1024,version:'v1',readOnly:true,textPage:{offset:0,nextOffset:10,eof:false}},load:async({offset,version})=>{window.pageRequests.push({offset,version});return {content:offset?'second page':'first page',version:'v1',textPage:{offset,nextOffset:20,eof:offset>0}}}}));
      window.showHtml=()=>root.render(React.createElement(HtmlPreview,{content:'<h1>Static HTML</h1><script>parent.executed=true</script><img src="https://invalid.example/blocked.png">'}));
      window.showNotebook=()=>root.render(React.createElement(NotebookPreview,{content:JSON.stringify({cells:[{cell_type:'markdown',source:['# Notebook preview']},{cell_type:'code',source:['print(42)'],outputs:[{text:['42']}]}]})}));
      window.invalidNotebook=(content)=>root.render(React.createElement(NotebookPreview,{content}));
      window.pageRequests=[];`,
    resolveDir: root,
    loader: "tsx",
  },
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const css =
  (await readFile(resolve(root, "ui/style.css"), "utf8")) +
  (await readFile(require.resolve("@yomni/ui/styles.css"), "utf8"));
const server = createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/app.js" ? "text/javascript" : "text/html; charset=utf-8",
  );
  response.end(
    request.url === "/app.js"
      ? bundle.outputFiles[0].contents
      : `<style>${css}</style><div id="root" style="height:600px"></div><script type="module" src="/app.js"></script>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage();
  const errors = [];
  const external = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().includes("invalid.example")) external.push(request.url());
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => typeof window.showMedia === "function");
  const source = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const stream = canvas.captureStream(20);
    const recorder = new MediaRecorder(stream, {
      mimeType: "video/webm;codecs=vp8",
    });
    const chunks = [];
    const finished = new Promise((done) => {
      recorder.ondataavailable = (event) => chunks.push(event.data);
      recorder.onstop = done;
    });
    recorder.start();
    for (let index = 0; index < 20; index++) {
      canvas.getContext("2d").fillStyle = index % 2 ? "red" : "blue";
      canvas.getContext("2d").fillRect(0, 0, 160, 90);
      await new Promise((done) => setTimeout(done, 50));
    }
    recorder.stop();
    await finished;
    stream.getTracks().forEach((track) => track.stop());
    return URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
  });
  await page.evaluate((source) => window.showMedia(source), source);
  await page.waitForFunction(
    () => document.querySelector("video")?.readyState >= 2,
  );
  assert.equal(await page.locator("video").getAttribute("controls"), null);
  await page.getByRole("button", { name: "播放", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector("video").currentTime > 0.1,
  );
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  assert.equal(
    await page.locator("video").evaluate((element) => element.paused),
    true,
  );
  await page.getByRole("button", { name: "音量", exact: true }).click();
  await page.getByRole("slider", { name: "音量大小" }).fill("0.35");
  assert.equal(
    await page.locator("video").evaluate((element) => element.volume),
    0.35,
  );
  await page.getByRole("button", { name: "静音", exact: true }).click();
  assert.equal(
    await page.locator("video").evaluate((element) => element.muted),
    true,
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "更多播放选项" }).click();
  await page.getByRole("menuitemradio", { name: "1.5×" }).click();
  assert.equal(
    await page.locator("video").evaluate((element) => element.playbackRate),
    1.5,
  );
  await page.getByRole("button", { name: "更多播放选项" }).click();
  await page.getByRole("menuitemcheckbox", { name: "循环播放" }).click();
  assert.equal(
    await page.locator("video").evaluate((element) => element.loop),
    true,
  );
  const enterFullscreen = page.getByRole("button", {
    name: "全屏",
    exact: true,
  });
  const exitFullscreen = page.getByRole("button", {
    name: "退出全屏",
    exact: true,
  });
  const fullscreenPlayer = () =>
    page.waitForFunction(
      () =>
        !!document.fullscreenElement?.classList.contains("file-video-preview"),
    );
  await page.getByRole("button", { name: "播放", exact: true }).click();
  await enterFullscreen.click();
  await fullscreenPlayer();
  await page.mouse.move(320, 220);
  await page.waitForFunction(
    () => document.querySelector(".file-media-toolbar").inert,
  );
  assert.equal(await exitFullscreen.count(), 1);
  assert.equal(await exitFullscreen.isVisible(), true);
  assert.equal(
    await page.locator("video").evaluate((video) => video.paused),
    false,
  );
  await exitFullscreen.click();
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.waitForFunction(
    () => document.activeElement?.ariaLabel === "全屏",
  );
  await page.keyboard.press("Enter");
  await fullscreenPlayer();
  await exitFullscreen.waitFor();
  await page.keyboard.press("Tab");
  await page.waitForFunction(
    () => document.activeElement?.ariaLabel === "退出全屏",
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.waitForFunction(
    () => document.activeElement?.ariaLabel === "全屏",
  );
  const output = resolve(
    root,
    "../../apps/desktop/artifacts/desktop/video-toolbar",
  );
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: resolve(output, "toolbar-light.png") });
  await page.setViewportSize({ width: 360, height: 700 });
  assert.equal(
    await page
      .locator(".file-media-toolbar")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
    true,
  );
  await page.screenshot({ path: resolve(output, "toolbar-narrow.png") });
  await page.setViewportSize({ width: 1280, height: 720 });
  await enterFullscreen.click();
  await fullscreenPlayer();
  await page.evaluate((source) => window.showMedia(source, false), source);
  await page.waitForFunction(
    () => !document.fullscreenElement && document.querySelector("video").paused,
  );
  await page.evaluate((source) => window.showMedia(source, true, "en"), source);
  await page.getByRole("button", { name: "Full screen", exact: true }).click();
  await page
    .getByRole("button", { name: "Exit full screen", exact: true })
    .waitFor();
  await page.evaluate(async (source) => {
    const replacement = URL.createObjectURL(await (await fetch(source)).blob());
    window.showMedia(replacement, true, "en");
  }, source);
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.evaluate(() => window.showText());
  await page.getByRole("button", { name: "下一页" }).click();
  await page.getByText("second page", { exact: true }).waitFor();
  await page.getByRole("button", { name: "上一页" }).click();
  await page.getByText("first page", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.pageRequests), [
    { offset: 10, version: "v1" },
    { offset: 0, version: "v1" },
  ]);
  await page.evaluate(() => window.showHtml());
  await page
    .frameLocator("iframe")
    .getByRole("heading", { name: "Static HTML" })
    .waitFor();
  assert.equal(await page.evaluate(() => window.executed), undefined);
  assert.equal(external.length, 0);
  await page.evaluate(() => window.showNotebook());
  await page.getByRole("heading", { name: "Notebook preview" }).waitFor();
  await page.getByText("42", { exact: true }).waitFor();
  await page.evaluate(() => window.invalidNotebook('{"cells":[null]}'));
  await page.getByRole("alert").waitFor();
  await page.evaluate(() =>
    window.invalidNotebook(
      '{"cells":[{"cell_type":"code","source":"safe","outputs":[null]}]}',
    ),
  );
  await page.getByText("safe", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Media playback/pause, text paging, sandbox HTML and notebook preview passed.",
  );
} finally {
  await browser?.close();
  server.close();
}
