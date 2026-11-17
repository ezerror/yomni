import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const ui = join(repo, "packages/ui");
const artifacts = join(
  repo,
  "apps/desktop/artifacts/desktop",
  `tabs-regression-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const css =
  (await readFile(join(ui, "src/tokens.css"), "utf8")) +
  (await readFile(join(ui, "src/styles.css"), "utf8")).replace(
    /^@import[^;]+;\s*/gm,
    "",
  );
const bundle = await build({
  stdin: {
    resolveDir: ui,
    sourcefile: "tabs-fixture.tsx",
    loader: "tsx",
    contents: `
      import React,{useState,useLayoutEffect} from "react";
      import {createRoot} from "react-dom/client";
      import {UiProvider} from "./src/provider";
      import {Tabs,TabsList,TabsTrigger,TabsContent} from "./src/tabs";
      function App(){
        const [value,setValue]=useState("0"),[width,setWidth]=useState(340);
        const [count,setCount]=useState(8),[long,setLong]=useState(false),[tick,setTick]=useState(0);
        const [theme,setTheme]=useState("light"),[variant,setVariant]=useState("pill");
        const [dir,setDir]=useState("ltr"),[motion,setMotion]=useState("reduced"),[mounted,setMounted]=useState(true);
        window.__tabsMetrics.inCommit=true;
        useLayoutEffect(()=>{window.__tabsMetrics.inCommit=false;});
        window.fixture={choose:setValue,width:setWidth,count:setCount,long:setLong,theme:setTheme,
          variant:setVariant,dir:setDir,motion:setMotion,mounted:setMounted,rerender:()=>setTick(x=>x+1),
          metrics:()=>({...window.__tabsMetrics,observers:[...new Set(window.__tabsMetrics.observers)]})};
        return <UiProvider theme={theme} locale="en" density="compact" motion={motion}
          style={{minHeight:420,padding:20,background:"var(--yomni-page)"}}>
          <output data-tick>{tick}</output>
          <div data-tabs-fixture dir={dir} style={{width,maxWidth:"100%"}}>
            {mounted&&<Tabs value={value} onValueChange={setValue} variant={variant}>
              <TabsList aria-label="Fixture tabs">{Array.from({length:count},(_,index)=>
                <TabsTrigger key={index} value={String(index)} disabled={index===2}>
                  {"Document "+(index+1)+(long?" with a longer label":"")}
                </TabsTrigger>)}</TabsList>
              {Array.from({length:count},(_,index)=><TabsContent key={index} value={String(index)}>Panel {index+1}</TabsContent>)}
            </Tabs>}
          </div>
        </UiProvider>;
      }
      createRoot(document.getElementById("root")).render(<App/>);
    `,
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
});
const instrumentation = `
  const metrics=window.__tabsMetrics={observers:[],disconnects:0,dimensionReads:0,commitReads:0,inCommit:false};
  const NativeResizeObserver=window.ResizeObserver;
  let sequence=0;
  window.ResizeObserver=class extends NativeResizeObserver{
    constructor(callback){super(callback);this.id=++sequence;this.tracksTabs=false;}
    observe(element,...options){
      if(element.matches?.(".yomni-tabs-scroll,.yomni-tabs-list")){this.tracksTabs=true;metrics.observers.push(this.id);}
      return super.observe(element,...options);
    }
    disconnect(){if(this.tracksTabs)metrics.disconnects++;return super.disconnect();}
  };
  for(const property of ["scrollWidth","clientWidth"]){
    const descriptor=Object.getOwnPropertyDescriptor(Element.prototype,property);
    Object.defineProperty(Element.prototype,property,{...descriptor,get(){
      if(this.classList?.contains("yomni-tabs-scroll")){metrics.dimensionReads++;if(metrics.inCommit)metrics.commitReads++;}
      return descriptor.get.call(this);
    }});
  }
`;
const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(
    `<style>body{margin:0}${css}</style><div id="root"></div><script>${instrumentation}</script><script>${bundle.outputFiles[0].text}</script>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const result = {
  artifacts,
  passed: false,
  checks: [],
  errors: [],
  screenshots: [],
};
let browser;
try {
  browser = await chromium.launch({
    channel: (process.env.YOMNI_E2E_BROWSER_CHANNEL ?? process.env.YOMNI_E2E_BROWSER_CHANNEL) || "chrome",
  });
  const page = await browser.newPage({
    viewport: { width: 800, height: 500 },
    reducedMotion: "no-preference",
  });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => result.errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const tabs = page.getByRole("tablist", { name: "Fixture tabs" });
  const viewport = page.locator(".yomni-tabs-scroll");
  const left = page.getByRole("button", {
    name: "Scroll tabs left",
    exact: true,
  });
  const right = page.getByRole("button", {
    name: "Scroll tabs right",
    exact: true,
  });
  const tab = (index) =>
    page.getByRole("tab", { name: `Document ${index + 1}`, exact: true });
  const flush = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  const metrics = () => page.evaluate(() => window.fixture.metrics());
  const visible = () =>
    viewport.evaluate((element) => {
      const selected = element.querySelector(
        '[role="tab"][aria-selected="true"]',
      );
      if (!selected) return false;
      const bounds = element.getBoundingClientRect(),
        item = selected.getBoundingClientRect();
      return item.left >= bounds.left - 1 && item.right <= bounds.right + 1;
    });

  await expect(tabs).toBeVisible();
  await expect(right).toBeVisible();
  await expect(left).toHaveCount(0);
  await expect.poll(visible).toBe(true);
  for (let index = 0; index < 6; index++) {
    await page.evaluate(() => window.fixture.rerender());
    await flush();
  }
  assert.equal(
    (await metrics()).observers.length,
    1,
    "Recreated children keep one observer for this mounted list",
  );
  assert.equal(
    (await metrics()).commitReads,
    0,
    "Dimensions are not synchronously read during the React layout commit",
  );
  result.coldCommitReads = (await metrics()).commitReads;
  const before = (await metrics()).dimensionReads;
  await viewport.evaluate((element) => {
    for (let index = 0; index < 20; index++)
      element.dispatchEvent(new Event("scroll"));
  });
  await flush();
  const burstReads = (await metrics()).dimensionReads - before;
  assert.ok(
    burstReads > 0 && burstReads <= 4,
    `Twenty scroll notifications coalesce into the read phase (${burstReads} dimension reads)`,
  );
  result.checks.push(
    "one observer across recreated children; no commit-time dimensions; scroll burst coalesces",
  );

  await page.evaluate(() => window.fixture.choose("7"));
  await expect(tab(7)).toHaveAttribute("aria-selected", "true");
  await expect.poll(visible).toBe(true);
  await expect(left).toBeVisible();
  const end = await viewport.evaluate((element) => element.scrollLeft);
  await left.click();
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollLeft))
    .toBeLessThan(end - 5);
  await expect(right).toBeVisible();
  result.checks.push(
    "external selection reveals the final tab; overflow arrows still scroll independently",
  );

  await page.evaluate(() => window.fixture.choose("0"));
  await tab(0).focus();
  for (const [key, index] of [
    ["ArrowRight", 1],
    ["ArrowRight", 3],
    ["Home", 0],
    ["End", 7],
    ["ArrowLeft", 6],
  ]) {
    await page.keyboard.press(key);
    await expect(tab(index)).toHaveAttribute("aria-selected", "true");
    await expect(tab(index)).toBeFocused();
    await expect.poll(visible).toBe(true);
  }
  result.checks.push(
    "Home/End/arrow keys retain focus and selection, skip disabled tabs and reveal the selected item",
  );

  await page.setViewportSize({ width: 1440, height: 500 });
  await page.evaluate(() => {
    window.fixture.choose("0");
    window.fixture.width(1200);
  });
  await expect(left).toHaveCount(0);
  await expect(right).toHaveCount(0);
  await page.setViewportSize({ width: 800, height: 500 });
  await page.evaluate(() => {
    window.fixture.width(340);
    window.fixture.count(2);
  });
  await expect(right).toHaveCount(0);
  await page.evaluate(() => {
    window.fixture.count(8);
    window.fixture.long(true);
  });
  await expect(right).toBeVisible();
  await page.evaluate(() => window.fixture.long(false));
  await expect.poll(visible).toBe(true);
  assert.equal((await metrics()).observers.length, 1);
  result.checks.push(
    "resizes and changing tab content update overflow without replacing the observer",
  );

  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      window.fixture.theme(theme);
      window.fixture.variant(theme === "dark" ? "underline" : "pill");
    }, theme);
    await page.evaluate(() => window.fixture.choose("5"));
    await expect.poll(visible).toBe(true);
    const file = join(artifacts, `tabs-${theme}-narrow.png`);
    await page.screenshot({ path: file });
    result.screenshots.push(file);
  }
  await page.evaluate(() => {
    window.fixture.variant("segment");
    window.fixture.motion("system");
    window.fixture.choose("3");
  });
  await expect.poll(visible).toBe(true);
  await expect
    .poll(() =>
      tabs
        .locator('[aria-selected="true"] [data-tabs-label]')
        .evaluate((element) => element.style.clipPath),
    )
    .not.toBe("inset(0 100% 0 0)");
  result.checks.push(
    "light/dark narrow layouts, underline and animated segment/pill selection remain visible",
  );

  await page.evaluate(() => {
    window.fixture.dir("rtl");
    window.fixture.motion("reduced");
    window.fixture.choose("0");
  });
  await tab(0).focus();
  await page.keyboard.press("End");
  await expect(tab(7)).toHaveAttribute("aria-selected", "true");
  await expect.poll(visible).toBe(true);
  await page.keyboard.press("ArrowLeft");
  await expect(tab(6)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(tab(0)).toHaveAttribute("aria-selected", "true");
  result.checks.push(
    "RTL preserves the existing physical arrow/Home/End selection behavior",
  );

  await page.evaluate(() => {
    window.fixture.rerender();
    window.fixture.mounted(false);
  });
  await expect(tabs).toHaveCount(0);
  await flush();
  assert.equal((await metrics()).disconnects, 1);
  assert.deepEqual(result.errors, []);
  result.metrics = await metrics();
  result.passed = true;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
}
