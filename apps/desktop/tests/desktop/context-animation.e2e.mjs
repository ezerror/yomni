import assert from "node:assert/strict";
import { _electron, expect } from "@playwright/test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const repository = resolve(import.meta.dirname, "../../../..");
const artifacts = join(repository, "apps/desktop/artifacts/context-animation");
await mkdir(artifacts, { recursive: true });
const temporary = await mkdtemp(join(artifacts, "run-"));
await build({
  stdin: {
    resolveDir: repository,
    loader: "tsx",
    contents: `
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{UiProvider}from'./packages/ui/src/provider';
import{AgentContextUsage}from'./packages/ui/src/agent-context-usage';
import './packages/ui/src/agent-context-usage.css';
const context={inputTokens:50000,inputBudget:200000,usage:{inputTokens:50000,outputTokens:2000},breakdown:{estimatedTokens:50000,parts:['system','project','tools','agents','user','assistant','tool-results','injected','mcp','skills'].map(category=>({category,tokens:5000}))}};
function App(){const[theme,setTheme]=useState('light'),[reduced,setReduced]=useState(false),[fallback,setFallback]=useState(false);window.configure=(theme,reduced,fallback)=>{setTheme(theme);setReduced(reduced);setFallback(fallback)};return <UiProvider theme={theme} motion={reduced?'reduced':'system'}><div style={{position:'fixed',bottom:24,right:24}}><AgentContextUsage context={fallback?{...context,breakdown:undefined}:context} locale="zh" model="test"/></div></UiProvider>};createRoot(document.getElementById('app')).render(<App/>);`,
  },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: join(temporary, "fixture.js"),
});
await writeFile(
  join(temporary, "index.html"),
  '<meta charset="utf-8"><style>:root{--yomni-font:Arial;--yomni-page:white;--yomni-ink:#222;--yomni-line:#ddd;--yomni-muted:#888;--yomni-soft:#eee;--yomni-code-font:monospace;color-scheme:light}body{margin:0}</style><link rel="stylesheet" href="fixture.css"><div id="app"></div><script type="module" src="fixture.js"></script>',
);
await writeFile(
  join(temporary, "main.cjs"),
  `const{app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:900,height:1000,webPreferences:{offscreen:true,backgroundThrottling:false}});w.webContents.setFrameRate(60);w.loadFile(${JSON.stringify(join(temporary, "index.html"))})});`,
);
const require = createRequire(import.meta.url);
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
  page.on("pageerror", (e) => errors.push(e.message));
  const reports = [];
  for (const [theme, width, fallback] of [
    ["light", 900, false],
    ["dark", 390, false],
    ["light", 900, true],
  ]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(
      ([theme, fallback]) => window.configure(theme, false, fallback),
      [theme, fallback],
    );
    await page.getByRole("button", { name: "上下文占用", exact: true }).click();
    const card = page.locator(".yomni-context-window");
    await expect(card).toBeVisible();
    await page.waitForTimeout(550);
    const report = await page.evaluate(async () => {
      const card = document.querySelector(".yomni-context-window"),
        head = card.querySelector(".yomni-context-head");
      const dots = [...card.querySelectorAll(".yomni-context-dot")];
      const point = () => {
        const r = card.getBoundingClientRect();
        const d = dots[0].getBoundingClientRect();
        return { height: r.height, top: r.top, dotY: d.y + d.height / 2 };
      };
      const flips = [],
        frames = [];
      const particles = () =>
        [...document.querySelectorAll(".yomni-context-flight")].map((node) => {
          const r = node.getBoundingClientRect();
          return {
            id: node.dataset.contextFlight,
            node,
            x: r.x + r.width / 2,
            y: r.y + r.height / 2,
          };
        });
      async function flip() {
        const before = point();
        const prior = particles();
        head.click();
        await Promise.resolve();
        const afterParticles = particles();
        flips.push({
          before,
          after: point(),
          count: afterParticles.length,
          continuous: prior.every((old) =>
            afterParticles.some(
              (next) =>
                next.node === old.node &&
                Math.hypot(next.x - old.x, next.y - old.y) < 0.1,
            ),
          ),
        });
      }
      let phase = "opening";
      async function capture(ms) {
        const start = performance.now();
        await new Promise((done) => {
          function tick(now) {
            const bars = [...card.querySelectorAll(".yomni-context-segment")];
            const destinations =
              head.getAttribute("aria-expanded") === "true" ? dots : bars;
            const flights = particles().map((particle) => {
              const index = bars.findIndex((bar) =>
                bar.classList.contains("yomni-context-part-" + particle.id),
              );
              const r = destinations[index].getBoundingClientRect();
              return {
                id: particle.id,
                distance: Math.hypot(
                  particle.x - r.x - r.width / 2,
                  particle.y - r.y - r.height / 2,
                ),
              };
            });
            frames.push({ t: now, phase, flights, ...point() });
            if (now - start < ms) requestAnimationFrame(tick);
            else done();
          }
          requestAnimationFrame(tick);
        });
      }
      await flip();
      await capture(600);
      const expanded = point();
      phase = "closing";
      await flip();
      await capture(600);
      const collapsed = point();
      phase = "rapid";
      const rapidRecording = capture(1100);
      for (let i = 0; i < 12; i++) {
        await flip();
        await new Promise((resolve) => setTimeout(resolve, 32));
      }
      await rapidRecording;
      return {
        flips,
        frames,
        expanded,
        collapsed,
        final: point(),
        expandedState: head.getAttribute("aria-expanded"),
        sameDots: dots.every((d) => d.isConnected),
        hiddenDots: dots.filter((d) => getComputedStyle(d).opacity === "0")
          .length,
        flights: document.querySelectorAll(".yomni-context-flight").length,
      };
    });
    assert.ok(
      report.flips[0].count === (fallback ? 2 : 5),
      "Flights must be visibly present, not removed",
    );
    for (const phase of ["opening", "closing"]) {
      const last = new Map();
      for (const frame of report.frames.filter((f) => f.phase === phase))
        for (const flight of frame.flights)
          last.set(flight.id, flight.distance);
      assert.equal(last.size, fallback ? 2 : 5);
      for (const distance of last.values())
        assert.ok(distance < 1, "Flight missed target: " + distance);
    }
    for (const flip of report.flips) {
      assert.equal(flip.continuous, true, "Reversal restarted a flight");
      assert.ok(
        Math.abs(flip.after.height - flip.before.height) < 1,
        JSON.stringify(flip),
      );
      assert.ok(
        Math.abs(flip.after.dotY - flip.before.dotY) < 1,
        JSON.stringify(flip),
      );
    }
    assert.ok(report.expanded.height > report.collapsed.height + 80);
    assert.equal(report.expandedState, "false");
    assert.ok(Math.abs(report.final.height - report.collapsed.height) < 1);
    assert.equal(report.sameDots, true);
    assert.equal(report.hiddenDots, 0);
    assert.equal(report.flights, 0);
    reports.push({ theme, width, fallback, ...report });
    await page.screenshot({
      path: join(temporary, `${theme}-${width}-${fallback}.png`),
    });
    await page.keyboard.press("Escape");
    await expect(card).not.toBeAttached();
  }
  await page.evaluate(() => window.configure("light", true, false));
  await page.getByRole("button", { name: "上下文占用", exact: true }).click();
  const card = page.locator(".yomni-context-window");
  await expect(card).toHaveClass(/is-reduced/);
  await card.locator(".yomni-context-head").click();
  assert.equal(
    await card
      .locator(".yomni-context-details")
      .evaluate((e) => getComputedStyle(e).transitionDuration),
    "0s",
  );
  assert.equal(
    await page
      .locator(".yomni-context-popover")
      .evaluate((e) => getComputedStyle(e).animationName),
    "none",
  );
  await page.evaluate(() => window.configure("light", false, false));
  await expect(card).not.toHaveClass(/is-reduced/);
  const popupReversals = await page.evaluate(async () => {
    const trigger = document.querySelector(".yomni-context-trigger");
    const changes = [];
    for (let i = 0; i < 12; i++) {
      const previous = document.querySelector(".yomni-context-popover");
      const before = previous ? Number(getComputedStyle(previous).opacity) : 0;
      trigger.click();
      await Promise.resolve();
      const popup = document.querySelector(".yomni-context-popover");
      changes.push({
        before,
        after: popup ? Number(getComputedStyle(popup).opacity) : 0,
        same: popup === previous,
      });
      await new Promise((resolve) => setTimeout(resolve, 32));
    }
    return changes;
  });
  for (const change of popupReversals) {
    // Re-mounting after a fully transparent exit has no visible discontinuity.
    assert.ok(change.same || change.before < 0.001, JSON.stringify(change));
    assert.ok(
      Math.abs(change.after - change.before) < 0.05,
      JSON.stringify(change),
    );
  }
  await page.keyboard.press("Escape");
  await expect(card).not.toBeAttached();
  assert.deepEqual(errors, []);
  await writeFile(
    join(temporary, "frames.json"),
    JSON.stringify(reports, null, 2),
  );
  console.log(
    "PASS: visible flights, exact arrivals, no reversal jumps, stable real dots, 12 rapid reversals, light/dark, narrow screen, fallback, reduced motion. " +
      temporary,
  );
} finally {
  await app.close();
}
