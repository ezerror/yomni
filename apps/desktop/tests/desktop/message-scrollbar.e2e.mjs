import assert from "node:assert/strict";
import { _electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
const require = createRequire(import.meta.url);
const repository = resolve(import.meta.dirname, "../../../..");
const artifacts = join(repository, "apps/desktop/artifacts/message-scrollbar");
await mkdir(artifacts, { recursive: true });
const temporary = await mkdtemp(join(artifacts, "run-"));
await build({
  stdin: {
    resolveDir: repository,
    loader: "tsx",
    contents: `
import React from'react';import{createRoot}from'react-dom/client';
import{MessageScroller}from'./packages/ui/src/message-scroller';
createRoot(document.getElementById('app')).render(<MessageScroller navigation="rail" busy>{Array.from({length:100},(_,i)=><React.Fragment key={i}><article data-message-id={'u-'+i} data-message-role="user"><p>Question {i}</p></article><article data-message-id={'a-'+i} data-message-role="assistant"><div className="message-content"><p>Conversation text {i}. A scrollbar should fade in when reading history.</p></div></article></React.Fragment>)}</MessageScroller>);`,
  },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: join(temporary, "renderer.js"),
});
const css = await readFile(
  join(repository, "packages/ui/src/message-scroller.css"),
  "utf8",
);
const scrollCss = await readFile(
  join(repository, "packages/ui/src/scroll-area.css"),
  "utf8",
);
await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><html><head><meta charset="utf-8"><style>${scrollCss}\n${css}
body{margin:0;padding:20px;font:14px/1.5 Arial;--yomni-ink:#242831;--yomni-muted:#71717a;--yomni-line:#ddd;--yomni-card:#fff;color:var(--yomni-ink);background:#fff}body.dark{--yomni-ink:#e4e4e7;--yomni-muted:#aaa;--yomni-line:#444;--yomni-card:#17191d;background:#17191d;color-scheme:dark;--yomni-scrollbar-thumb:color-mix(in srgb,var(--yomni-ink) 16%,transparent)}#app{height:500px;width:760px}.yomni-message-scroller-content{padding:20px 50px}article p{margin:0 0 16px}</style></head><body><div id="app"></div><script type="module" src="renderer.js"></script></body></html>`,
);
await writeFile(
  join(temporary, "main.cjs"),
  `const{app,BrowserWindow}=require('electron');app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:820,height:560,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true,nodeIntegration:false}});w.webContents.setFrameRate(60);await w.loadFile(${JSON.stringify(join(temporary, "index.html"))});});`,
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
  await expect(page.locator('[data-message-id="a-99"]')).toBeAttached();
  const style = () =>
    viewport.evaluate((view) => ({
      value: Number(
        getComputedStyle(view).getPropertyValue(
          "--yomni-message-scrollbar-opacity",
        ),
      ),
      thumb: getComputedStyle(view, "::-webkit-scrollbar-thumb")
        .backgroundColor,
      barWidth: getComputedStyle(view, "::-webkit-scrollbar").width,
      barDisplay: getComputedStyle(view, "::-webkit-scrollbar").display,
      clientWidth: view.clientWidth,
      bottom: view.scrollHeight - view.clientHeight - view.scrollTop,
    }));
  await expect.poll(async () => (await style()).bottom).toBeLessThan(2);
  await expect.poll(async () => (await style()).value).toBe(0);
  const bottom = await style();
  assert.equal(bottom.barWidth, "6px");
  assert.notEqual(bottom.barDisplay, "none");
  // Hover must not override the bottom-hidden state in the shared scrollbar CSS.
  await viewport.hover();
  await page.waitForTimeout(320);
  assert.equal((await style()).thumb, bottom.thumb);
  await page.screenshot({ path: join(temporary, "bottom-hidden.png") });
  await viewport.evaluate((view) => {
    view.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
    );
    view.scrollTop -= 140;
  });
  await expect(viewport).toHaveAttribute("data-scrollbar-visible", "true");
  await page.waitForTimeout(80);
  const intermediate = await style();
  assert.ok(
    intermediate.value > 0 && intermediate.value < 1,
    JSON.stringify(intermediate),
  );
  await expect.poll(async () => (await style()).value).toBe(1);
  const visible = await style();
  assert.equal(visible.clientWidth, bottom.clientWidth);
  assert.notEqual(visible.thumb, bottom.thumb);
  assert.equal(
    await viewport
      .locator("p")
      .first()
      .evaluate((node) =>
        Number(
          getComputedStyle(node).getPropertyValue(
            "--yomni-message-scrollbar-opacity",
          ),
        ),
      ),
    0,
    "Scrollbar animation must not inherit into every transcript element",
  );
  await page.screenshot({ path: join(temporary, "history-visible-light.png") });
  const drag = await viewport.evaluate((view) => {
    const bounds = view.getBoundingClientRect();
    const height = Math.min(
      view.clientHeight,
      Math.max(28, (view.clientHeight * view.clientHeight) / view.scrollHeight),
    );
    return {
      x: bounds.right - 3,
      y:
        bounds.top +
        ((view.clientHeight - height) * view.scrollTop) /
          (view.scrollHeight - view.clientHeight) +
        height / 2,
      toY: bounds.top + 100,
      top: view.scrollTop,
    };
  });
  await page.mouse.move(drag.x, drag.y);
  await page.mouse.down();
  await page.mouse.move(drag.x, drag.toY, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() => viewport.evaluate((view) => view.scrollTop))
    .toBeLessThan(drag.top - 100);
  // Preserve native keyboard behavior; no custom imitation of scrollbar input.
  await viewport.focus();
  await page.keyboard.press("Home");
  await expect.poll(() => viewport.evaluate((view) => view.scrollTop)).toBe(0);
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => viewport.evaluate((view) => view.scrollTop))
    .toBeGreaterThan(100);
  await page.keyboard.press("End");
  await expect.poll(async () => (await style()).bottom).toBeLessThan(2);
  await expect.poll(async () => (await style()).value).toBe(0);
  await page.keyboard.press("PageUp");
  await expect.poll(async () => (await style()).value).toBe(1);
  await page.evaluate(() => document.body.classList.add("dark"));
  await page.screenshot({ path: join(temporary, "history-visible-dark.png") });
  await page.getByRole("button", { name: "回到最新" }).click();
  await expect.poll(async () => (await style()).value).toBe(0);
  await viewport.evaluate((view) => {
    const row = document.createElement("p");
    row.textContent = "Streaming output at the live edge";
    view.firstElementChild.append(row);
  });
  await expect.poll(async () => (await style()).bottom).toBeLessThan(2);
  assert.equal((await style()).value, 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await viewport.evaluate((view) => {
    view.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -100, bubbles: true }),
    );
    view.scrollTop -= 100;
  });
  await expect.poll(async () => (await style()).value).toBe(1);
  assert.equal(
    await viewport.evaluate(
      (view) => getComputedStyle(view).transitionDuration,
    ),
    "0s",
  );
  // Short transcripts must not show a scrollbar thumb.
  await viewport.evaluate((view) =>
    view.firstElementChild.replaceChildren(
      document.createTextNode("Short conversation"),
    ),
  );
  await expect.poll(async () => (await style()).value).toBe(0);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      { bottom, intermediate, visible, artifacts: temporary },
      null,
      2,
    ),
  );
  console.log(
    "PASS: bottom-hidden, gradual reveal, stable text width, light/dark, native dragging/keyboard scrolling, live-edge streaming, and reduced motion.",
  );
} finally {
  await app.close();
}
