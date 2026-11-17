import { _electron as electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const root = resolve(import.meta.dirname, "../../../..");
const directory = resolve(root, "artifacts/context-window");
await mkdir(directory, { recursive: true });
await writeFile(
  resolve(directory, "fixture.html"),
  '<link rel="stylesheet" href="fixture.css"><div id="root"></div><script type="module" src="fixture.js"></script>',
);
await writeFile(
  resolve(directory, "fixture.tsx"),
  `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {UiProvider} from '../../packages/ui/dist/provider.js';
import {AgentContextUsage} from '../../packages/ui/dist/agent-context-usage.js';
import '../../packages/ui/dist/styles.css';
import '../../plugins/workbench/src/frontend/features/chat/composer.css';
const initial={inputTokens:128775,inputBudget:200000,usage:{inputTokens:120000,outputTokens:12000,cacheReadTokens:60000},breakdown:{estimatedTokens:100000,parts:[["system",10000],["project",5000],["tools",15000],["agents",10000],["user",20000],["assistant",10000],["tool-results",10000],["injected",5000],["mcp",10000],["skills",5000]].map(([category,tokens])=>({category,tokens}))}};
function App(){const[context,setContext]=useState(initial),[theme,setTheme]=useState('dark'),[busy,setBusy]=useState(false),[locale,setLocale]=useState('zh'),[motion,setMotion]=useState('system');return <UiProvider theme={theme} motion={motion}><main id="fixture-main" style={{height:'100vh',padding:32,background:'var(--yomni-page)',color:'var(--yomni-ink)',display:'flex',flexDirection:'column',boxSizing:'border-box'}}><div style={{display:'flex',gap:10,flexWrap:'wrap'}}><button onClick={()=>setContext(c=>c.usage?.inputTokens===120000?{...initial,usage:{...initial.usage,inputTokens:98765}}:initial)}>Ticker update</button><button onClick={()=>setTheme(t=>t==='dark'?'light':'dark')}>Theme</button><button onClick={()=>{setBusy(true);setContext({inputTokens:194000,inputBudget:200000,usage:{inputTokens:194000,outputTokens:16000,cacheReadTokens:100000}})}}>Compact</button><button onClick={()=>{setBusy(false);setContext({inputTokens:40000,inputBudget:200000})}}>Estimate</button><button onClick={()=>setContext({inputTokens:0,inputBudget:0})}>Unknown</button><button onClick={()=>setLocale(l=>l==='zh'?'en':'zh')}>Language</button><button onClick={()=>setMotion('reduced')}>Reduce motion</button></div><div style={{marginTop:'auto',alignSelf:'flex-end'}}><AgentContextUsage collisionBoundary={document.getElementById("fixture-main")} context={context} compacting={busy} model="deepseek-chat" locale={locale}/></div></main></UiProvider>}
createRoot(document.getElementById('root')).render(<App/>);document.body.style.margin='0';
`,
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
  `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{globalThis.previewWindow=new BrowserWindow({width:760,height:640,show:false,webPreferences:{contextIsolation:true}});previewWindow.loadURL(process.env.YOMNI_PREVIEW_URL)});app.on('window-all-closed',()=>app.quit());`,
);
const server = createServer(async (request, response) => {
  const name =
    new URL(request.url, "http://localhost").pathname.slice(1) ||
    "fixture.html";
  if (!["fixture.html", "fixture.js", "fixture.css"].includes(name)) {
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
  application = await electron.launch({
    args: [resolve(directory, "bootstrap.cjs")],
    env: {
      ...process.env,
      YOMNI_PREVIEW_URL: `http://127.0.0.1:${server.address().port}/fixture.html`,
    },
  });
  const page = await application.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const trigger = page.getByRole("button", { name: "上下文占用", exact: true });
  await expect(trigger).toContainText("66%");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const popup = page.getByRole("dialog", { name: "上下文窗口", exact: true });
  const card = popup.locator(".yomni-context-window");
  await expect(popup).toBeVisible();
  await expect(card.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "66",
  );
  const compactBounds = await popup.boundingBox();
  assert.ok(compactBounds.width <= 300 && compactBounds.height < 300);
  const percentNumber = card.locator(".yomni-context-percent .yomni-context-number");
  await expect(percentNumber).toHaveAttribute("aria-label", "66.0");
  // Compare each visible target glyph with its clipping cell, not the hidden strip.
  const expectAlignedDigits = () =>
    expect
      .poll(() =>
        percentNumber.evaluate((element) => {
          const cells = [...element.querySelectorAll(".yomni-context-digit")];
          return (
            cells.length > 0 &&
            cells.every((cell, index) => {
              const target = cell.querySelectorAll(
                ".yomni-context-digit-column > span",
              )[
                Number(
                  element.getAttribute("aria-label").replace(/\D/g, "")[index],
                )
              ];
              const bounds = cell.getBoundingClientRect(),
                glyph = target.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(
                element.querySelector(".yomni-context-number-sizer"),
              );
              const baselineText = range.getBoundingClientRect();
              range.selectNodeContents(target);
              const animatedText = range.getBoundingClientRect();
              return (
                Math.abs(bounds.top - glyph.top) < 0.15 &&
                Math.abs(baselineText.top - animatedText.top) < 0.15 &&
                Math.abs(bounds.height - glyph.height) < 0.15 &&
                getComputedStyle(target).fontStyle === "normal"
              );
            })
          );
        }),
      )
      .toBe(true);
  await expectAlignedDigits();
  await expect(percentNumber).not.toHaveClass(/is-rolling/);
  await page
    .getByRole("button", { name: "Ticker update", exact: true })
    .evaluate((element) => element.click());
  await expect(percentNumber).toHaveAttribute("aria-label", "55.4");
  await expect(percentNumber).toHaveClass(/is-rolling/);
  await expectAlignedDigits();
  await page
    .getByRole("button", { name: "Ticker update", exact: true })
    .evaluate((element) => element.click());
  await expect(percentNumber).toHaveAttribute("aria-label", "66.0");
  await expectAlignedDigits();
  await expect(percentNumber).not.toHaveClass(/is-rolling/);
  await expect(percentNumber.locator(".yomni-context-number-sizer")).toHaveCSS(
    "visibility",
    "visible",
  );
  await expect(percentNumber.locator(".yomni-context-glyphs")).toHaveCSS(
    "visibility",
    "hidden",
  );
  assert.equal(
    await card.locator(".yomni-context-used").evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(
        element.querySelector(".yomni-context-number-sizer"),
      );
      const number = range.getBoundingClientRect();
      range.selectNodeContents(element.lastElementChild);
      const budget = range.getBoundingClientRect();
      return (
        Math.abs(number.top - budget.top) < 0.15 &&
        Math.abs(number.bottom - budget.bottom) < 0.15
      );
    }),
    true,
  );
  const header = card.locator(".yomni-context-head");
  await expect(header).toBeFocused();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await page.screenshot({
    path: resolve(directory, "dark-collapsed.png"),
    animations: "disabled",
  });
  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(card.locator(".yomni-context-details")).toHaveAttribute(
    "aria-hidden",
    "false",
  );
  await expect(card.locator(".yomni-context-summary li")).toHaveCount(5);
  await expect(card).toContainText("用户消息");
  await expect(card).toContainText("技能目录与加载内容");
  await expect(page.locator(".yomni-context-flight")).toHaveCount(5);
  await expect(
    card.locator(".yomni-context-summary .yomni-context-dot").first(),
  ).toHaveCSS("opacity", "1");
  await expect
    .poll(() =>
      card.locator(".yomni-context-number[aria-label]").evaluateAll((numbers) =>
        numbers.every((number) => {
          const range = document.createRange();
          range.selectNodeContents(
            number.querySelector(".yomni-context-number-sizer"),
          );
          const reference = range.getBoundingClientRect();
          const digits = number.getAttribute("aria-label").replace(/\D/g, "");
          return [...number.querySelectorAll(".yomni-context-digit")].every(
            (cell, index) => {
              range.selectNodeContents(
                cell.querySelectorAll(".yomni-context-digit-column > span")[
                  Number(digits[index])
                ],
              );
              return (
                Math.abs(range.getBoundingClientRect().top - reference.top) <
                0.15
              );
            },
          );
        }),
      ),
    )
    .toBe(true);
  await page.waitForTimeout(750);
  await page.screenshot({
    path: resolve(directory, "dark-expanded.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await trigger.click();
  await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.evaluate(() => {
    document.getElementById("fixture-main").style.width = "300px";
  });
  await expect
    .poll(async () => {
      const bounds = await card.boundingBox();
      return bounds.x >= 0 && bounds.x + bounds.width <= 300;
    })
    .toBe(true);
  await page.screenshot({
    path: resolve(directory, "pane-boundary.png"),
    animations: "disabled",
  });
  await page.evaluate(() => {
    document.getElementById("fixture-main").style.width = "100%";
  });
  await page.screenshot({
    path: resolve(directory, "light.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Compact", exact: true }).click();
  await trigger.click();
  await expect(card).toHaveClass(/is-warning/);
  await expect(card).toHaveClass(/is-compacting/);
  await expect(card).toContainText("正在压缩上下文");
  await expect(card.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "100",
  );
  await expect(card).toContainText("超出预算");
  await page.screenshot({
    path: resolve(directory, "compacting.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Estimate", exact: true }).click();
  await page.getByRole("button", { name: "Language", exact: true }).click();
  await page
    .getByRole("button", { name: "Reduce motion", exact: true })
    .click();
  const englishTrigger = page.getByRole("button", {
    name: "Context usage",
    exact: true,
  });
  await englishTrigger.click();
  const englishCard = page.locator(".yomni-context-window");
  await expect(englishCard).toContainText("Estimated usage");
  await englishCard.locator(".yomni-context-head").click();
  await expect(englishCard.locator(".yomni-context-flight")).toHaveCount(0);
  await expect(englishCard).not.toContainText("Cached input");
  await expect(englishCard.locator(".yomni-context-digit")).toHaveCount(0);
  assert(
    (await englishCard
      .locator(".yomni-context-percent")
      .evaluate((node) =>
        parseFloat(getComputedStyle(node).transitionDuration),
      )) <= 0.001,
  );
  await page.setViewportSize({ width: 340, height: 620 });
  await expect(englishCard).toBeVisible();
  await expect
    .poll(async () => {
      const bounds = await englishCard.boundingBox();
      return bounds.x >= 0 && bounds.x + bounds.width <= 340;
    })
    .toBe(true);
  await page.screenshot({
    path: resolve(directory, "narrow.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Unknown", exact: true }).click();
  await englishTrigger.click();
  await expect(englishCard).toContainText("Budget unavailable");
  await expect(englishCard.getByRole("progressbar")).not.toHaveAttribute(
    "aria-valuenow",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real counts, continuous disclosure and stable dots, themes, focus/Escape, compaction/overflow, estimates, unknown budget, reduced motion and narrow viewport.",
  );
} finally {
  await application?.close();
  await new Promise((resolve) => server.close(resolve));
}
