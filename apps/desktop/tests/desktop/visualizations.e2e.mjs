import { _electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "../..");
const artifacts = join(root, "artifacts/visualizations");
await mkdir(artifacts, { recursive: true });
const temporary = await mkdtemp(join(artifacts, "run-"));
const workspace = join(temporary, "workspace");
await mkdir(workspace);
const sessionId = "aabbeecc-1111-4222-8333-112233445566";
const artifactPath = join(temporary, "store/artifacts/2026/10/27", sessionId);
const sourceRoot = join(artifactPath, "sources");
await mkdir(sourceRoot, { recursive: true });
const source = join(sourceRoot, "simulation.html");
await writeFile(
  join(temporary, "store/artifacts/directories.json"),
  JSON.stringify([
    { scope: { projectId: "project", sessionId }, path: artifactPath },
  ]),
);
await writeFile(
  source,
  `<style>#simulation{padding:16px}label{display:block}output{font-size:32px}button{margin-top:12px;padding:8px}section{height:160px}</style>
<div id="simulation"><label>Date <input aria-label="Date" type="range" min="1" max="365" value="80"></label><output id="date">80</output><section class="card" aria-label="Orbit diagram"><svg viewBox="0 0 400 120"><circle cx="200" cy="60" r="30" fill="var(--viz-series-1)"/></svg></section><button id="follow">Explain selection</button><button id="animate">Animate</button><span id="frame">0</span></div>
<script>
const input=document.querySelector('input'),output=document.querySelector('output');
function restore(state){input.value=state?.modelContent?.date??80;output.value=input.value}
restore(window.openai.widgetState);
input.oninput=()=>{output.value=input.value;window.openai.setWidgetState({modelContent:{date:Number(input.value)},privateContent:{secret:'private-only'}}).catch(console.error)};
window.documentId=Math.random();window.globalsCount=0;let frames=0;let playing=false;
function tick(){if(!playing)return;document.querySelector('#frame').textContent=String(++frames);requestAnimationFrame(tick)}
document.querySelector('#animate').onclick=()=>{playing=!playing;window.animationPlaying=playing;if(playing)requestAnimationFrame(tick)};
window.addEventListener('openai:set_globals',event=>{window.globalsCount++;if('widgetState' in event.detail.globals){restore(event.detail.globals.widgetState);frames=0}});
document.querySelector('#follow').onclick=event=>{window.followCount=(window.followCount||0)+1;window.followTrusted=event.isTrusted;return window.openai.sendFollowUpMessage({prompt:'Explain selected date '+input.value,title:'Investigate date'}).catch(()=>{});};
</script>`,
);
const productPolicy = (
  await readFile(join(root, "src/renderer/index.html"), "utf8")
).match(/content="(default-src [^"]+)"/)?.[1];
assert.ok(productPolicy);
await writeFile(
  join(temporary, "preload.cjs"),
  `const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('yomni',{command:(id,input)=>ipcRenderer.invoke('test:command',{id,input}),documents:{open:html=>ipcRenderer.invoke('test:document',{type:'open',input:html}),release:url=>ipcRenderer.invoke('test:document',{type:'release',input:url}),consumeUserGesture:input=>ipcRenderer.invoke('test:document',{type:'gesture',input})},fixture:()=>ipcRenderer.invoke('test:fixture')});`,
);

const deliveredRenderer = await readFile(
  resolve(root, "../../plugins/visualize/dist/ui/host.js"),
  "utf8",
);
await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
import React from 'react';import{createRoot}from'react-dom/client';
import {HostPanelErrorBoundary} from './src/renderer/src/features/plugin-ui/HostPanelErrorBoundary';
globalThis.__yomniTrustedRenderer={react:React};
const rendererUrl=URL.createObjectURL(new Blob([${JSON.stringify(deliveredRenderer)}],{type:'text/javascript'}));
const VisualizationPanel=(await import(rendererUrl)).default;
URL.revokeObjectURL(rendererUrl);
function BrokenPlugin(){throw new Error('fixture plugin renderer failed');}
window.followups=[];window.ready=false;
const api={command:{execute:(id,input)=>window.yomni.command(id,input)},documents:window.yomni.documents,followUp:async prompt=>{window.followups.push(prompt)}};
window.yomni.fixture().then(fixture=>{
 window.fixture=fixture;
 const root=createRoot(document.getElementById('app').attachShadow({mode:'open'}));
 window.renderStream=tick=>{
   const style=getComputedStyle(document.body),colors={};
   for(const name of ['page','ink','muted','control','soft','line','card']){const value=style.getPropertyValue('--yomni-'+name).trim();if(value)colors[name]=value;}
   const snapshot={locale:'en',slot:'message',theme:{mode:document.body.classList.contains('dark')?'dark':'light',colors,accent:'#ef6624'},view:{title:'Visualization',children:[],data:{reference:{path:fixture.path,title:'Season simulator'}}}};
   root.render(<><div data-testid="host-shell"/><HostPanelErrorBoundary owner="yomni.visualize" locale="en"><div style={{'--stream-tick':String(tick)}}>{window.breakPlugin?<BrokenPlugin/>:<VisualizationPanel api={api} snapshot={snapshot}/>}</div></HostPanelErrorBoundary></>);
 };
 new MutationObserver(()=>window.renderStream(0)).observe(document.body,{attributes:true,attributeFilter:['class']});
 window.renderStream(0);window.ready=true;
});
`,
  },
  bundle: true,
  format: "esm",
  outfile: join(temporary, "renderer.js"),
  jsx: "automatic",
  loader: { ".css": "text" },
  plugins: [
    {
      name: "test-scope",
      setup(b) {
        b.onResolve(
          { filter: /PluginUiProvider$|^react-i18next$/ },
          ({ path }) => ({ path, namespace: "test-scope" }),
        );
        b.onLoad({ filter: /.*/, namespace: "test-scope" }, ({ path }) => ({
          contents: path.endsWith("PluginUiProvider")
            ? `export const usePluginUi=()=>({projectId:'project',sessionId:'${sessionId}'});`
            : `export const useTranslation=()=>({i18n:{language:'en'}});`,
        }));
      },
    },
  ],
});
await writeFile(
  join(temporary, "renderer.css"),
  await readFile(resolve(root, "../../plugins/visualize/ui/visualization.css")),
);
await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${productPolicy}"><link rel="stylesheet" href="renderer.css"><style>body{margin:0;padding:20px;--yomni-ink:#191b20;--yomni-muted:#656974;--yomni-page:#f7f3eb;--yomni-control:white;--yomni-soft:#f2f2f3;--yomni-line:#ddd;--yomni-accent:#ef6624;background:#f7f3eb;color-scheme:light}body.dark{--yomni-ink:#ecedf0;--yomni-page:#17191d;--yomni-control:#24262b;--yomni-card:#24262b;--yomni-soft:#292b30;--yomni-muted:#a6abb4;--yomni-line:#44474e;background:#17191d;color-scheme:dark}</style></head><body><div id="app"></div><script type="module" src="renderer.js"></script></body></html>`,
);
await build({
  stdin: {
    resolveDir: root,
    loader: "ts",
    contents: `
import {app,BrowserWindow,ipcMain,protocol} from 'electron';
import {activate} from '../../plugins/visualize/src/index';
import {toolProviderFixture,readPluginManifest} from '../../tools/test-fixtures/tool-provider-client';
import {ResourceLifetime} from '@yomni/plugin-host';
import {SandboxDocuments} from './src/main/plugin-surfaces/sandbox-documents';
import {join} from 'node:path';
protocol.registerSchemesAsPrivileged([{scheme:'yomni-sandbox-document',privileges:{standard:true,secure:true}}]);
app.whenReady().then(async()=>{
 const scope={projectId:'project',sessionId:${JSON.stringify(sessionId)},workspacePath:${JSON.stringify(workspace)}};
 const documents=new SandboxDocuments();
 const context={...scope,runId:'fixture',signal:new AbortController().signal};
 const lifetime=new ResourceLifetime(context.signal);
 const provider=await toolProviderFixture(activate,{pluginId:'yomni.visualize',lifetime,storagePath:${JSON.stringify(join(temporary, "store"))},resourcePath:${JSON.stringify(resolve(root, "../../plugins/visualize"))},signal:context.signal,services:{directoryGrants:{call:async()=>({signal:lifetime.signal,release:()=>{}})}},sandboxDocuments:{preview:(input,context)=>documents.preview(input,context)}},readPluginManifest(${JSON.stringify(resolve(root, "../../plugins/visualize"))}));
 const contributions=provider.contributions;
 const commands=new Map(contributions.commands.map(command=>[command.id,command]));
 const open=path=>commands.get('yomni.visualize.open').run({path},{context});
 const publication=await provider.invoke('ui_publish',{path:${JSON.stringify(source)},title:'Season simulator'},context);
 if(!publication.directive.startsWith('visualize'))throw new Error('Missing publication directive');
 const snapshot=await open(publication.path);
 globalThis.testTools={preview:input=>provider.invoke('ui_preview',input,context),read:()=>provider.invoke('ui_read',{path:snapshot.path},context),useFile:async path=>{const next=await provider.invoke('ui_publish',{path},context);Object.assign(snapshot,await open(next.path));},scope,snapshot};
 ipcMain.handle('test:fixture',()=>({path:snapshot.path}));
 ipcMain.handle('test:command',(event,value)=>{if(event.senderFrame!==event.sender.mainFrame)throw new Error('Host required');return commands.get(value.id).run(value.input,{context});});
 ipcMain.handle('test:document',(event,value)=>{if(event.senderFrame!==event.sender.mainFrame)throw new Error('Host required');if(value.type==='open')return documents.open(event.sender,'fixture',value.input);if(value.type==='release')return documents.release('fixture',value.input);return documents.consume(event.sender.id,'fixture',value.input);});
 const win=new BrowserWindow({show:false,width:800,height:900,webPreferences:{preload:${JSON.stringify(join(temporary, "preload.cjs"))},sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
 win.webContents.setFrameRate(60);
 await win.loadFile(${JSON.stringify(join(temporary, "index.html"))});
});
`,
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  external: ["electron"],
  outfile: join(temporary, "main.cjs"),
});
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
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.waitForFunction(() => window.ready);
  const widget = page.frameLocator("iframe");
  await expect(widget.locator("output")).toHaveText("80");
  await expect
    .poll(() =>
      widget
        .locator("html")
        .evaluate((node) => getComputedStyle(node).backgroundColor),
    )
    .toBe("rgb(247, 243, 235)");
  assert.equal(
    await widget
      .locator("body")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  assert.notEqual(
    await widget
      .locator(".card")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  await widget.getByRole("slider", { name: "Date" }).fill("172");
  await expect(widget.locator("output")).toHaveText("172");
  // Hidden Electron windows do not reliably route CDP mouse clicks into an
  // opaque-origin child. Dispatch its DOM click; main-window controls use mouse.
  await widget.locator("#animate").dispatchEvent("click");
  const documentId = await widget
    .locator("body")
    .evaluate(() => window.documentId);
  await page.evaluate(() => {
    let tick = 0;
    window.streamTimer = setInterval(() => window.renderStream(++tick), 20);
  });
  await expect
    .poll(async () => Number(await widget.locator("#frame").textContent()), {
      timeout: 12000,
    })
    .toBeGreaterThan(2);
  assert.equal(
    await widget.locator("body").evaluate(() => window.documentId),
    documentId,
  );
  await page.evaluate(() => clearInterval(window.streamTimer));
  assert.ok(
    (await widget.locator("body").evaluate(() => window.globalsCount)) < 6,
  );
  await expect(widget.locator("output")).toHaveText("172");
  await widget.locator("#animate").dispatchEvent("click");
  await expect
    .poll(() =>
      electron.evaluate(
        async () => (await globalThis.testTools.read()).modelContent,
      ),
    )
    .toEqual({ date: 172 });
  await page.getByRole("button", { name: "Expand", exact: true }).click();
  await expect(page.locator("dialog:modal")).toHaveCount(1);
  await expect(widget.locator("output")).toHaveText("172");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog:modal")).toHaveCount(0);
  await expect(widget.locator("output")).toHaveText("172");
  await page.evaluate(() => document.body.classList.add("dark"));
  await expect
    .poll(() =>
      widget
        .locator("html")
        .evaluate((node) => getComputedStyle(node).backgroundColor),
    )
    .toBe("rgb(23, 25, 29)");
  await expect
    .poll(() =>
      widget.locator("body").evaluate((el) => getComputedStyle(el).color),
    )
    .toBe("rgb(236, 237, 240)");
  await widget
    .getByRole("button", { name: "Explain selection" })
    .dispatchEvent("click");
  await expect(
    page.getByRole("button", { name: "Send follow-up" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Send follow-up" }).click();
  const followups = await page.evaluate(() => window.followups);
  assert.equal(followups.length, 1);
  assert.equal(followups[0], "Explain selected date 172");
  assert.doesNotMatch(followups[0], /private-only/);
  await expect(
    page.getByRole("button", { name: "Send follow-up" }),
  ).toHaveCount(0);
  // Offscreen Electron does not reliably dispatch mouse clicks into opaque
  // children. Exercise native pointer authorization and the DOM bridge
  // separately, with a real native input at this iframe's button coordinates.
  const followBox = await widget.locator("#follow").boundingBox();
  await electron.evaluate(({ BrowserWindow }, box) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const x = Math.round(box.x + box.width / 2),
      y = Math.round(box.y + box.height / 2);
    contents.sendInputEvent({ type: "mouseMove", x, y });
    contents.sendInputEvent({
      type: "mouseDown",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    contents.sendInputEvent({
      type: "mouseUp",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }, followBox);
  await widget.locator("#follow").dispatchEvent("click");
  await expect.poll(() => page.evaluate(() => window.followups.length)).toBe(2);
  await expect(
    page.getByRole("button", { name: "Send follow-up" }),
  ).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.followups), [
    "Explain selected date 172",
    "Explain selected date 172",
  ]);
  // One consumed native activation cannot authorize a later scripted request.
  await widget.locator("#follow").dispatchEvent("click");
  await expect(
    page.getByRole("button", { name: "Send follow-up" }),
  ).toBeVisible();
  assert.equal(await page.evaluate(() => window.followups.length), 2);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.reload();
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("172");
  await page.setViewportSize({ width: 375, height: 800 });
  await expect
    .poll(() =>
      page
        .frameLocator("iframe")
        .locator("body")
        .evaluate((el) => el.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: join(temporary, "narrow.png"),
    fullPage: true,
  });
  for (const width of [728, 375]) {
    const preview = await electron.evaluate(
      async (_electron, input) => {
        const result = await globalThis.testTools.preview(input);
        return {
          width: result.width,
          height: result.height,
          errors: result.errors,
          bytes: result.images[0].data.length,
        };
      },
      { path: source, width },
    );
    assert.equal(preview.width, width);
    assert.ok(preview.height >= 80);
    assert.ok(preview.bytes > 1000);
    assert.deepEqual(preview.errors, []);
  }
  const interactive = await electron.evaluate(async (_electron, path) => {
    const result = await globalThis.testTools.preview({
      path,
      actions: [
        { selector: "input", type: "input", value: "91" },
        { selector: "#follow", type: "click" },
      ],
    });
    return {
      diagnostics: result.diagnostics,
      beforeActions: result.beforeActions,
      actions: result.actions,
      errors: result.errors,
      nextStep: result.nextStep,
      persisted: (await globalThis.testTools.read()).modelContent,
    };
  }, source);
  assert.deepEqual(interactive.errors, []);
  assert.deepEqual(interactive.diagnostics.modelContent, { date: 91 });
  assert.equal(
    interactive.beforeActions.controls.find(
      (control) => control.tag === "input",
    ).value,
    "80",
  );
  assert.ok(interactive.diagnostics.savedStates > 0);
  assert.equal(interactive.diagnostics.followUpRequests.length, 1);
  assert.match(interactive.diagnostics.followUpRequests[0].prompt, /91/);
  assert.deepEqual(interactive.persisted, { date: 172 });
  assert.match(interactive.nextStep, /ui_publish/);
  const invisibleCanvas = join(sourceRoot, "invisible-canvas.html");
  await writeFile(
    invisibleCanvas,
    '<svg id="globe" width="300" height="200"></svg><script>const canvas=document.createElement("canvas");canvas.style.display="none";document.querySelector("svg").append(canvas);</script>',
  );
  const drawingWarnings = await electron.evaluate(
    async (_electron, path) =>
      (await globalThis.testTools.preview({ path })).warnings,
    invisibleCanvas,
  );
  assert.ok(drawingWarnings.some((warning) => warning.includes("inside SVG")));
  assert.ok(drawingWarnings.some((warning) => warning.includes("hidden")));
  const broken = join(sourceRoot, "broken.html");
  await writeFile(
    broken,
    '<div>Broken simulation</div><script>throw new Error("preview-diagnostic-test")</script>',
  );
  const brokenErrors = await electron.evaluate(
    async (_electron, path) =>
      (await globalThis.testTools.preview({ path })).errors,
    broken,
  );
  assert.ok(
    brokenErrors.some((error) => error.includes("preview-diagnostic-test")),
  );
  const denied = await page
    .frameLocator("iframe")
    .locator("body")
    .evaluate(async () => {
      let parentDenied = false,
        networkDenied = false;
      try {
        void parent.document.body;
      } catch {
        parentDenied = true;
      }
      try {
        await fetch("https://example.com");
      } catch {
        networkDenied = true;
      }
      return { parentDenied, networkDenied, node: typeof window.require };
    });
  assert.deepEqual(denied, {
    parentDenied: true,
    networkDenied: true,
    node: "undefined",
  });
  assert.deepEqual(pageErrors, []);
  if (
    process.env.YOMNI_CURRENT_VISUALIZATION_HTML ??
    process.env.YOMNI_CURRENT_VISUALIZATION_HTML
  ) {
    const current = join(sourceRoot, "current-conversation.html");
    await writeFile(
      current,
      await readFile(
        process.env.YOMNI_CURRENT_VISUALIZATION_HTML ??
          process.env.YOMNI_CURRENT_VISUALIZATION_HTML,
      ),
    );
    await electron.evaluate(
      async (_electron, path) => globalThis.testTools.useFile(path),
      current,
    );
    await page.reload();
    const currentWidget = page.frameLocator("iframe");
    await expect(currentWidget.locator("#ssDate")).toBeVisible();
    const startDay = Number(
      await currentWidget.locator("#ssDate").inputValue(),
    );
    await currentWidget.locator("#ssPlay").dispatchEvent("click");
    await page.evaluate(() => {
      let tick = 0;
      window.streamTimer = setInterval(() => window.renderStream(++tick), 20);
    });
    await expect
      .poll(
        async () => Number(await currentWidget.locator("#ssDate").inputValue()),
        { timeout: 12000 },
      )
      .toBeGreaterThan(startDay + 3);
    await page.evaluate(() => clearInterval(window.streamTimer));
    await currentWidget.locator("#ssPlay").dispatchEvent("click");
    await expect(currentWidget.locator("#ssPlay")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect
      .poll(async () => {
        const box = await currentWidget.locator("body").evaluate((element) => ({
          content: Math.ceil(element.getBoundingClientRect().height),
          viewport: innerHeight,
        }));
        return box.viewport >= box.content - 2;
      })
      .toBe(true);
    await page.screenshot({
      path: join(temporary, "current-conversation-playing.png"),
      fullPage: true,
    });
    console.log(
      "Actual conversation animation progressed during continuous host streaming updates.",
    );
  }
  if (
    process.env.YOMNI_VISUALIZATION_REPLAY_HTML ??
    process.env.YOMNI_VISUALIZATION_REPLAY_HTML
  ) {
    const replay = join(sourceRoot, "replayed-visualization.html");
    await writeFile(
      replay,
      await readFile(
        process.env.YOMNI_VISUALIZATION_REPLAY_HTML ??
          process.env.YOMNI_VISUALIZATION_REPLAY_HTML,
      ),
    );
    const replayCheck = await electron.evaluate(async (_electron, path) => {
      const result = await globalThis.testTools.preview({
        path,
        width: 728,
        waitMs: 500,
        actions: [
          { selector: "#ss-latRange", type: "input", value: "60" },
          { selector: "#ss-tiltRange", type: "input", value: "10" },
          { selector: "#ss-explain", type: "click" },
        ],
      });
      await globalThis.testTools.useFile(path);
      return {
        diagnostics: result.diagnostics,
        errors: result.errors,
        warnings: result.warnings,
        actions: result.actions,
      };
    }, replay);
    assert.deepEqual(replayCheck.errors, []);
    assert.deepEqual(replayCheck.warnings, []);
    assert.ok(replayCheck.actions.every((action) => !action.error));
    assert.equal(replayCheck.diagnostics.modelContent.latitude, 60);
    assert.equal(replayCheck.diagnostics.modelContent.obliquity, 10);
    assert.equal(replayCheck.diagnostics.followUpRequests.length, 1);
    await page.reload();
    const recovered = page.frameLocator("iframe");
    await expect(recovered.locator("#ss-globe canvas")).toBeVisible();
    await expect
      .poll(() =>
        recovered.locator("#ss-globe canvas").evaluate((canvas) => {
          const bytes = canvas
            .getContext("2d")
            .getImageData(0, 0, canvas.width, canvas.height).data;
          let painted = 0;
          for (let index = 3; index < bytes.length; index += 4)
            if (bytes[index]) painted++;
          return painted;
        }),
      )
      .toBeGreaterThan(1000);
    await recovered.locator("#ss-latRange").fill("60");
    await expect
      .poll(() =>
        electron.evaluate(
          async () =>
            (await globalThis.testTools.read()).modelContent?.latitude,
        ),
      )
      .toBe(60);
    await recovered.locator("#ss-play").dispatchEvent("click");
    await expect(recovered.locator("#ss-play")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await recovered.locator("#ss-play").dispatchEvent("click");
    await expect(recovered.locator("#ss-play")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await page.setViewportSize({ width: 800, height: 1100 });
    await page.screenshot({
      path: join(temporary, "recovered-desktop.png"),
      fullPage: true,
    });
    await page.evaluate(() => document.body.classList.add("dark"));
    await expect
      .poll(() =>
        recovered
          .locator("body")
          .evaluate((element) => getComputedStyle(element).color),
      )
      .toBe("rgb(236, 237, 240)");
    await page.screenshot({
      path: join(temporary, "recovered-dark.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 375, height: 1100 });
    await expect
      .poll(() =>
        recovered
          .locator("body")
          .evaluate((element) => element.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await page.screenshot({
      path: join(temporary, "recovered-narrow.png"),
      fullPage: true,
    });
    console.log(
      `Replayed conversation visualization passed. Screenshots: ${temporary}`,
    );
  }
  await page.evaluate(() => {
    window.breakPlugin = true;
    window.renderStream(0);
  });
  await expect(page.getByRole("alert")).toContainText(
    "Plugin content is unavailable",
  );
  await expect(page.getByTestId("host-shell")).toHaveCount(1);
  assert.deepEqual(pageErrors, []);
  console.log(
    `Visualization browser checks passed. Screenshot: ${join(temporary, "narrow.png")}`,
  );
} finally {
  await electron.close();
}
