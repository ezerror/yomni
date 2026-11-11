import { _electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

// An isolated, hidden renderer: no Yomni startup, providers, projects or plugin builds.
const require = createRequire(import.meta.url);
const repository = resolve(import.meta.dirname, "../../../..");
const temporary = await mkdtemp(join(tmpdir(), "pal-scroller-performance-"));
const baseline =
  (process.env.YOMNI_SCROLLER_BASELINE ?? process.env.PAL_SCROLLER_BASELINE) ===
  "1";
const previousSource = baseline
  ? execFileSync("git", ["show", "HEAD:packages/ui/src/message-scroller.tsx"], {
      cwd: repository,
      encoding: "utf8",
      windowsHide: true,
    })
  : undefined;
await build({
  stdin: {
    resolveDir: repository,
    loader: "tsx",
    contents: `import React from 'react';import{createRoot}from'react-dom/client';
import{MessageScroller}from'./packages/ui/src/message-scroller';
const words='A substantial paragraph used to test reading anchors and long expanded reasoning. '.repeat(4);
createRoot(document.getElementById('app')).render(<MessageScroller navigation="rail" busy><>
{Array.from({length:180},(_,i)=><React.Fragment key={i}><article data-message-id={'u-'+i} data-message-role="user"><p>Question {i}</p></article><article data-message-id={'a-'+i} data-message-role="assistant"><div className="message-content"><p>Answer {i} {words}</p></div></article></React.Fragment>)}
<article data-message-id="long-thought" data-message-role="assistant"><section className="mu-agent-reasoning">{Array.from({length:2400},(_,i)=><p id={'reason-'+i} key={i}>Thought {i}. {words}</p>)}</section></article>
<article data-message-id="last-answer" data-message-role="assistant"><div className="message-content"><p id="tail">Final answer {'streamed text '.repeat(18000)}</p></div></article>
</></MessageScroller>);`,
  },
  bundle: true,
  format: "esm",
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: join(temporary, "renderer.js"),
  jsx: "automatic",
  plugins: previousSource
    ? [
        {
          name: "baseline-scroller",
          setup(b) {
            b.onLoad({ filter: /[/\\]message-scroller\.tsx$/ }, () => ({
              contents: previousSource,
              loader: "tsx",
            }));
          },
        },
      ]
    : [],
});
const css = await readFile(
  join(repository, "packages/ui/src/message-scroller.css"),
  "utf8",
);
await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><html><head><meta charset="utf-8"><style>${css}
body{margin:0;font:14px/1.5 sans-serif}#app{height:600px;width:800px}.mu-message-scroller-content{padding:16px 50px}.mu-message-scroller-preview{background:white}p{margin:12px 0}article[data-message-role=user]{font-weight:bold}</style></head><body><div id="app"></div><script type="module" src="renderer.js"></script></body></html>`,
);
await writeFile(
  join(temporary, "main.cjs"),
  `const{app,BrowserWindow}=require('electron');app.commandLine.appendSwitch('disable-renderer-backgrounding');app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1000,height:800,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true,nodeIntegration:false}});await win.loadFile(${JSON.stringify(join(temporary, "index.html"))});});`,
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
  page.on("pageerror", (error) => errors.push(error.message));
  const viewport = page.locator(".mu-message-scroller-viewport");
  const rail = page.locator(".mu-message-scroller-rail");
  await expect(rail.getByRole("button")).toHaveCount(180);
  // Explicit upward intent pauses following, as it does in a real transcript.
  await viewport.evaluate((view) => {
    view.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -100, bubbles: true }),
    );
    const thought = document.getElementById("reason-1800");
    view.scrollTop +=
      thought.getBoundingClientRect().top -
      view.getBoundingClientRect().top -
      12;
  });
  await expect
    .poll(() => viewport.evaluate((view) => view.scrollTop > 10000))
    .toBe(true);
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    const counters = (window.scrollerCounters = {
      bounds: 0,
      paragraphScans: 0,
      largeTextReads: 0,
      frames: 0,
      maxFrame: 0,
    });
    const originalBounds = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      counters.bounds++;
      return originalBounds.call(this);
    };
    const originalQuery = Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll = function (selector) {
      if (/(?:^|,)\s*(?:p|pre)(?:\s*,|\s*$)/.test(selector))
        counters.paragraphScans++;
      return originalQuery.call(this, selector);
    };
    const textDescriptor = Object.getOwnPropertyDescriptor(
      Node.prototype,
      "textContent",
    );
    Object.defineProperty(Node.prototype, "textContent", {
      ...textDescriptor,
      get() {
        const value = textDescriptor.get.call(this);
        if (value?.length > 4096) counters.largeTextReads++;
        return value;
      },
    });
    const tail = document.getElementById("tail");
    let count = 0;
    window.streaming = new Promise((resolve) => {
      const timer = setInterval(() => {
        tail.append(document.createTextNode(" delta"));
        if (++count === 50) {
          clearInterval(timer);
          setTimeout(resolve, 200);
        }
      }, 20);
    });
    let previous = performance.now();
    const frame = (now) => {
      counters.frames++;
      counters.maxFrame = Math.max(counters.maxFrame, now - previous);
      previous = now;
      if (count < 50) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await page.evaluate(() => window.streaming);
  const counters = await page.evaluate(() => window.scrollerCounters);
  console.log(
    JSON.stringify({ mode: baseline ? "baseline" : "optimized", ...counters }),
  );
  if (!baseline) {
    assert.equal(
      counters.paragraphScans,
      0,
      "streaming must not scan all paragraphs",
    );
    assert.equal(
      counters.largeTextReads,
      0,
      "rail previews must not read complete long messages",
    );
    assert.ok(
      counters.bounds < 500,
      `bounded anchor/navigation layout reads: ${counters.bounds}`,
    );
    const anchorTop = await page
      .locator("#reason-1800")
      .evaluate((node) => node.getBoundingClientRect().top);
    await page.locator("#app").evaluate((node) => {
      node.style.width = "620px";
    });
    await expect
      .poll(async () =>
        Math.abs(
          (await page
            .locator("#reason-1800")
            .evaluate((node) => node.getBoundingClientRect().top)) - anchorTop,
        ),
      )
      .toBeLessThan(3);
    console.log(
      "PASS: cold content above the viewport preserves the reading anchor.",
    );
    // A cold historical turn/image can finish layout above the reading point.
    // This must not look like the user's upward scrolling has stalled/jumped.
    const beforePreload = await page
      .locator("#reason-1800")
      .evaluate((node) => node.getBoundingClientRect().top);
    await page.locator('[data-message-id="a-0"]').evaluate((node) => {
      const preload = document.createElement("div");
      preload.style.height = "480px";
      node.append(preload);
    });
    await expect
      .poll(async () =>
        Math.abs(
          (await page
            .locator("#reason-1800")
            .evaluate((node) => node.getBoundingClientRect().top)) -
            beforePreload,
        ),
      )
      .toBeLessThan(3);
    // Structure changes still refresh navigation; content mutations refresh excerpts.
    await page.locator(".mu-message-scroller-content").evaluate((node) => {
      const row = document.createElement("article");
      row.dataset.messageId = "new-user";
      row.dataset.messageRole = "user";
      row.textContent = "Newly appended question";
      node.append(row);
      document.querySelector('[data-message-id="a-0"] p').firstChild.nodeValue =
        "Updated answer preview";
    });
    await expect(rail.getByRole("button")).toHaveCount(181);
    await page.locator(".mu-message-scroller-ticks").evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.waitForTimeout(200);
    await rail.getByRole("button").first().hover();
    await expect(page.locator(".mu-message-scroller-preview")).toContainText(
      "Updated answer preview",
    );
    await rail.getByRole("button").first().click();
    await expect
      .poll(() => viewport.evaluate((view) => view.scrollTop))
      .toBeLessThan(32);
    await page.getByRole("button", { name: "回到底部" }).click();
    await expect
      .poll(() =>
        viewport.evaluate(
          (view) => view.scrollHeight - view.clientHeight - view.scrollTop,
        ),
      )
      .toBeLessThan(2);
    await page.locator("#tail").evaluate((node) => {
      for (let i = 0; i < 30; i++) node.append(document.createElement("br"));
    });
    await expect
      .poll(() =>
        viewport.evaluate(
          (view) => view.scrollHeight - view.clientHeight - view.scrollTop,
        ),
      )
      .toBeLessThan(2);
    assert.deepEqual(errors, []);
    console.log(
      "PASS: bounded streaming navigation, live previews, reading anchor resize, navigation and live-edge following",
    );
  }
} finally {
  await electron.close();
}
