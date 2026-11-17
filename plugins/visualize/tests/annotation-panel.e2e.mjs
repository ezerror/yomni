import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const fragment = `
<div class="viz-carousel" aria-label="Player variants">
  <section data-variant="Compact"><article id="compact-player" aria-label="Compact player"><output></output></article></section>
  <section data-variant="Editorial" hidden><article id="editorial-player" aria-label="Editorial player"><output></output></article></section>
</div>
<style>.viz-carousel article{width:240px;height:100px;padding:16px;border:1px solid var(--border)}.viz-carousel section{min-height:130px}</style>
<script>
  window.models = {};
  for (const id of ['compact-player','editorial-player']) {
    const player = document.getElementById(id);
    const state = window.models[id] = { radius:18, accent:'#7c3aed', playing:true, density:'compact' };
    function render() {
      player.style.borderRadius = state.radius + 'px';
      player.style.setProperty('--player-accent', state.accent);
      player.dataset.radius = state.radius;
      player.dataset.accent = state.accent;
      player.dataset.playing = state.playing;
      player.dataset.density = state.density;
      player.querySelector('output').textContent = id + ': ' + JSON.stringify(state);
    }
    render();
    const tweak = new Tweak({ container:player, onChange:render });
    tweak.addSlider(state, 'radius', { label:'Radius', min:0, max:40, unit:'px', reference:'player.radius' });
    tweak.addColorPicker(state, 'accent', { label:'Accent', reference:'--player-accent' });
    tweak.addToggle(state, 'playing', { label:'Playing' });
    tweak.addSelect(state, 'density', { label:'Density', options:['compact','comfortable'] });
  }
</script>`;
const built = await build({
  stdin: {
    resolveDir: root,
    sourcefile: "annotation-panel-harness.tsx",
    loader: "tsx",
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { VisualizationFrame } from './ui/VisualizationFrame';
      import css from './ui/visualization.css';
      const style = document.createElement('style');style.textContent=css;document.head.append(style);
      window.followUps=[];window.saves=[];window.opened=[];window.released=[];
      const api={
        command:{ execute:async(id,input)=>{
          if(id==='yomni.visualize.open') return {path:'test/snapshot.html',sourcePath:'test/player.html',state:null,html:${JSON.stringify(fragment)}};
          if(id==='yomni.visualize.state'){window.saves.push(input);return null;}
          throw Error('Unexpected command '+id);
        }},
        documents:{
          open:async(html)=>{const url=URL.createObjectURL(new Blob([html],{type:'text/html'}));window.opened.push(url);return {url};},
          release:async(url)=>{window.released.push(url);URL.revokeObjectURL(url);},
          consumeUserGesture:async()=>true,
        },
        followUp:async(prompt)=>{window.followUps.push(prompt);},
      };
      const app=createRoot(document.getElementById('app'));
      app.render(<VisualizationFrame reference={{path:'test/snapshot.html',title:'Player preview'}} api={api} locale='zh-CN'/>);
      window.unmount=()=>app.unmount();
    `,
  },
  alias: { react: resolve(root, "../../node_modules/react"), "react-dom": resolve(root, "../../node_modules/react-dom") },
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  loader: { ".css": "text" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = createServer((request, response) => {
  response.setHeader("Content-Type", request.url === "/harness.js" ? "text/javascript" : "text/html");
  response.end(request.url === "/harness.js" ? built.outputFiles[0].contents : `<!doctype html><style>:root{color-scheme:light;--yomni-ink:#202124;--yomni-page:#fff;--yomni-soft:#f2f2f3;--yomni-line:#d9dbe0;--yomni-control:#fff;--yomni-muted:#656974;--yomni-accent:#ef6624}body{font:14px system-ui;margin:20px}#app{width:728px;max-width:100%}</style><div id="app"></div><script type="module" src="/harness.js"></script>`);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({ headless:true, ...(process.platform === "win32" ? {channel:"msedge"} : {}) });
  const page = await browser.newPage({ viewport:{width:1000,height:1200} });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://**/*', route => route.abort());
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const frame = page.frameLocator('iframe');
  await expect(page.locator('iframe')).toHaveAttribute('scrolling', 'no');
  await page.getByRole('button', { name: '展开', exact: true }).click();
  await expect(page.locator('iframe')).toHaveAttribute('scrolling', 'auto');
  await page.getByRole('button', { name: '收起', exact: true }).click();
  await expect(page.locator('iframe')).toHaveAttribute('scrolling', 'no');
  const panel = page.getByRole('region', {name:'设计调整'});
  await expect(panel.getByRole('button', {name:'调整设计',exact:true})).toBeVisible();
  await panel.getByRole('button', {name:'调整设计',exact:true}).click();
  await expect(panel.locator('fieldset')).toHaveCount(1);
  await expect(panel.locator('legend')).toHaveText('Compact player');
  const compact = frame.locator('#compact-player');
  const setRadius = async(value) => {
    await panel.getByRole('slider', {name:'Radius (px)'}).evaluate((input,value)=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,String(value));
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }, value);
  };
  await setRadius(31);
  await expect(compact).toHaveAttribute('data-radius','31');
  await panel.getByLabel('Accent hex').fill('#ff6600');
  await expect(compact).toHaveAttribute('data-accent','#ff6600');
  await panel.getByRole('checkbox',{name:'Playing'}).uncheck();
  await expect(compact).toHaveAttribute('data-playing','false');
  await panel.getByRole('combobox',{name:'Density'}).selectOption('comfortable');
  await expect(compact).toHaveAttribute('data-density','comfortable');
  // Capture inside the sandbox must select a design target without swallowing host controls.
  await compact.click();
  await expect(panel.getByRole('slider',{name:'Radius (px)'})).toHaveValue('31');
  const original = panel.getByRole('button',{name:'按住查看原始设计'});
  await original.focus();
  await page.keyboard.down('Space');
  await expect(compact).toHaveAttribute('data-radius','18');
  await expect(compact).toHaveAttribute('data-playing','true');
  await page.keyboard.up('Space');
  await expect(compact).toHaveAttribute('data-radius','31');
  await expect(compact).toHaveAttribute('data-playing','false');
  await frame.locator('.viz-carousel-next').click();
  await expect(panel.locator('fieldset')).toHaveCount(1);
  await expect(panel.locator('legend')).toHaveText('Editorial player');
  await expect(panel.getByRole('slider',{name:'Radius (px)'})).toHaveValue('18');
  await setRadius(27);
  await expect(frame.locator('#editorial-player')).toHaveAttribute('data-radius','27');
  await frame.locator('.viz-carousel-previous').click();
  await expect(panel.locator('legend')).toHaveText('Compact player');
  await expect(panel.getByRole('slider',{name:'Radius (px)'})).toHaveValue('31');
  await expect(compact).toHaveAttribute('data-radius','31');
  await panel.getByRole('button',{name:'重置',exact:true}).click();
  await expect(compact).toHaveAttribute('data-radius','18');
  await expect(compact).toHaveAttribute('data-accent','#7c3aed');
  await expect(compact).toHaveAttribute('data-playing','true');
  await expect(compact).toHaveAttribute('data-density','compact');
  await expect(frame.locator('#editorial-player')).toHaveAttribute('data-radius','18');
  await expect(panel.getByRole('button',{name:'提交设计调整'})).toBeDisabled();
  await setRadius(29);
  await panel.getByRole('button',{name:'提交设计调整'}).click();
  await expect.poll(()=>page.evaluate(()=>window.followUps.length)).toBe(1);
  const prompt=await page.evaluate(()=>window.followUps[0]);
  assert.match(prompt,/Compact player/);
  assert.match(prompt,/player\.radius/);
  assert.match(prompt,/"from": 18/);
  assert.match(prompt,/"to": 29/);
  await expect(panel.getByRole('button',{name:'调整设计',exact:true})).toBeVisible();
  assert.equal(await page.evaluate(()=>window.opened.length),1,'Control updates must not reload the iframe');
  assert.deepEqual(await page.evaluate(()=>window.saves),[],'Design previews must not overwrite saved widget state');
  assert.deepEqual(errors,[]);
  await page.evaluate(()=>window.unmount());
  await expect.poll(()=>page.evaluate(()=>window.released.length)).toBe(1);
  console.log('Real React frame and annotation panel pass four control types, original preview, variant isolation, reset, follow-up and resource lifecycle.');
} finally {
  await browser?.close();
  await new Promise(done=>server.close(done));
}
