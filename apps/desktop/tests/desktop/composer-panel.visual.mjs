import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";

// Render the production surface and statistics with deterministic sample metrics.
const artifacts = resolve("artifacts/composer-panel");
await mkdir(artifacts, { recursive: true });
const bundle = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { PromptInputSurface, PromptInputTextarea, PromptInputToolbar } from '../../packages/ui/src/chat.tsx';
      import { ComposerRunPanel } from './../../plugins/workbench/src/frontend/features/chat/ComposerRunPanel.tsx';
      import i18n from 'i18next';
      import { initReactI18next } from 'react-i18next';
      i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { core: {} } }, initImmediate: false });
      const h = React.createElement;
      const root = createRoot(document.getElementById('root'));
      const sample = {durationMs: 2200, model: 'deepseek-flash', usageSource: 'estimate',
        thinkingDurationMs: 0, thinkingTokens: 0, thinkingTokensEstimated: true,
        usage: {inputTokens: 14500, outputTokens: 345}};
      window.renderPanel = (props = {}) => root.render(h('div', {className: 'composer-with-accessory'},
        h(ComposerRunPanel, {key: props.scope ?? 'session-a', running: true, runKey: 'run-a',
          metrics: sample, activity: 'generating', ...props},
          h(PromptInputSurface, {className: 'composer'},
            h(PromptInputTextarea, {placeholder: '告诉 Yomni 你想完成什么……'}),
            h(PromptInputToolbar, null,
              h('span', null, '＋　完全访问权限'),
              h('span', {style: {marginLeft: 'auto'}}, 'deepseek-flash　　最小　　10%　　■'))),
        )));
      window.renderPanel();
    `,
    resolveDir: resolve("."),
    loader: "tsx",
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
  loader: { ".svg": "dataurl" },
  write: false,
});
const sheets = await Promise.all(
  [
    "../../packages/ui/src/chat.css",
    "../../plugins/workbench/src/frontend/features/chat/messages.css",
    "../../plugins/workbench/src/frontend/features/chat/composer.css",
  ].map((path) => readFile(path, "utf8")),
);
const html = `<html><meta charset="utf-8"><style>
  :root {--conversation-width:1080px;--yomni-card:white;--yomni-page:white;--yomni-line:#e4e4e7;--yomni-accent:#d56b47;--yomni-ink:#25262b;--yomni-muted:#7a818d;--yomni-control-radius:24px}
  * {box-sizing:border-box} body {margin:0;padding:60px 24px;background:white;font-family:Arial,sans-serif}
  .composer-with-accessory {max-width:1080px;margin:auto}
  .yomni-prompt-input {padding:18px;box-shadow:0 12px 30px #00000012}
  .yomni-prompt-input textarea {min-height:70px}
  .yomni-prompt-input-toolbar {height:32px;color:#7a818d;font-size:14px}
  .model-brand-icon {width:13px;height:13px}
  ${sheets.join("\n")}
  </style><div id="root"></div><script>${bundle.outputFiles[0].text}</script></html>`;
await writeFile(resolve(artifacts, "preview.html"), html);
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  for (const width of [1200, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 350 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(html);
    await page
      .locator(".composer-run-panel")
      .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const geometry = await page.evaluate(() => {
      const card = document.querySelector(".composer");
      const panel = document.querySelector(".composer-run-panel");
      const c = card.getBoundingClientRect(),
        p = panel.getBoundingClientRect();
      const overlapHit = document.elementFromPoint(
        c.x + c.width / 2,
        c.bottom - 10,
      );
      return {
        exposed: p.bottom - c.bottom,
        overlap: c.bottom - p.top,
        sameWidth: c.width === p.width,
        cardAbove: card.contains(overlapHit),
        statsBottom: document
          .querySelector(".statistics-items")
          .getBoundingClientRect().bottom,
        panelBottom: p.bottom,
      };
    });
    assert.equal(geometry.exposed, 32);
    assert.equal(geometry.overlap, 24);
    assert.ok(geometry.sameWidth && geometry.cardAbove);
    assert.ok(geometry.statsBottom <= geometry.panelBottom);
    await page.screenshot({ path: resolve(artifacts, `${width}.png`) });
    console.log(JSON.stringify({ width, ...geometry }));
    if (width === 1200) {
      const panel = page.locator(".composer-run-panel");
      await page.evaluate(() => window.renderPanel({ activity: "waiting" }));
      await expect(panel).toHaveAttribute("data-status", "waiting");
      await page.evaluate(() => window.renderPanel({ activity: "tool" }));
      await expect(panel).toHaveAttribute("data-status", "tool");
      const cells = page.locator(".statistics-items > span");
      const originalWidth = (await cells.nth(2).boundingBox()).width;
      await page.evaluate(() =>
        window.renderPanel({
          metrics: {
            durationMs: 2200,
            model: "deepseek-flash",
            usageSource: "provider",
            thinkingDurationMs: 0,
            thinkingTokens: 0,
            thinkingTokensEstimated: false,
            usage: { inputTokens: 14500, outputTokens: 2200 },
          },
        }),
      );
      await expect
        .poll(
          async () => {
            const text = await cells.nth(2).textContent();
            const speed = Number(text.match(/[\d.]+/)[0]);
            return speed > 156.8 && speed < 1000;
          },
          { intervals: [30], timeout: 400 },
        )
        .toBe(true);
      await expect(cells.nth(2)).toContainText("1000.0 tok/s");
      assert.equal((await cells.nth(2).boundingBox()).width, originalWidth);
      await page.evaluate(() =>
        window.renderPanel({
          running: false,
          runKey: undefined,
          metrics: undefined,
          outcome: "completed",
        }),
      );
      await expect(panel).toHaveAttribute("data-status", "completed");
      await expect(cells.nth(2)).toContainText("1000.0 tok/s");
      await page.screenshot({ path: resolve(artifacts, "completed.png") });
      await expect(panel).toBeAttached();
      await expect
        .poll(() => panel.getAttribute("class"), {
          intervals: [50],
          timeout: 4000,
        })
        .toMatch(/composer-run-panel-closing/);
      await expect(panel).toHaveCount(0, { timeout: 1000 });
      await page.evaluate(() =>
        window.renderPanel({ runKey: "run-b", activity: "waiting" }),
      );
      await expect(panel).toHaveAttribute("data-status", "waiting");
      await page.evaluate(() =>
        window.renderPanel({
          running: false,
          runKey: undefined,
          metrics: undefined,
          outcome: "cancelled",
        }),
      );
      await expect(panel).toHaveAttribute("data-status", "cancelled");
      await page.evaluate(() =>
        window.renderPanel({ runKey: "run-c", activity: "generating" }),
      );
      await expect(panel).toHaveAttribute("data-status", "generating");
      await page.evaluate(() =>
        window.renderPanel({
          scope: "session-b",
          running: false,
          metrics: undefined,
          runKey: undefined,
        }),
      );
      await expect(panel).toHaveCount(0);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.evaluate(() =>
        window.renderPanel({
          scope: "session-b",
          runKey: "run-d",
          activity: "waiting",
        }),
      );
      await expect(panel).toHaveAttribute("data-status", "waiting");
      assert.equal(
        await page
          .locator(".composer-run-status-dot")
          .evaluate((el) => getComputedStyle(el).animationName),
        "none",
      );
      console.log(
        "Lifecycle: waiting, tools, smooth speed, final retention, close, restart, cancellation, session reset passed",
      );
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
