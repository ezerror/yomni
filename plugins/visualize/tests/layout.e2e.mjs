import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const built = await build({
  entryPoints: [fileURLToPath(new URL("../src/runtime.ts", import.meta.url))],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const runtime = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString("base64")}`
);
const browser = await chromium.launch({
  headless: true,
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
});
try {
  const page = await browser.newPage();
  await page.setContent(`<iframe style="width:728px;height:320px;border:0" sandbox="allow-scripts allow-forms"></iframe><script>
    window.heights=[];window.addEventListener('message',e=>{if(e.data.channel==='layout'&&e.data.type==='height'){window.heights.push(e.data.value);document.querySelector('iframe').style.height=e.data.value+'px';}});
  </script>`);
  const fragment = `<div id="chart"><svg style="width:100%;display:block"></svg></div><script>
    window.nativeErrors=[];window.events=[];window.styleChanges=0;
    window.addEventListener('error',event=>{if(event.message.startsWith('ResizeObserver'))window.nativeErrors.push(event.message);});
    new MutationObserver(records=>window.styleChanges+=records.length).observe(document.documentElement,{attributes:true});
    document.addEventListener('openai:set_globals',event=>window.events.push(Object.keys(event.detail.globals)));
    const root=document.querySelector('#chart'),svg=document.querySelector('svg');
    function draw(){window.draws=(window.draws||0)+1;svg.setAttribute('height',root.clientWidth<500?'300':'200');}
    draw();new ResizeObserver(draw).observe(root);
  </script>`;
  await page
    .locator("iframe")
    .evaluate(
      (frame, html) => (frame.srcdoc = html),
      runtime.visualizationDocument(fragment, "layout", null, undefined, true),
    );
  const frame = page.frameLocator("iframe");
  await expect
    .poll(() => page.evaluate(() => window.heights.length))
    .toBeGreaterThan(0);
  for (const width of [375, 728, 410, 728]) {
    await page
      .locator("iframe")
      .evaluate((node, width) => (node.style.width = width + "px"), width);
    await expect
      .poll(() => frame.locator("svg").getAttribute("height"))
      .toBe(width < 500 ? "300" : "200");
    await expect
      .poll(() =>
        frame
          .locator("body")
          .evaluate(() => document.documentElement.scrollHeight - innerHeight),
      )
      .toBeLessThanOrEqual(0);
  }
  const snapshot = () =>
    frame.locator("body").evaluate(() => ({
      draws: window.draws,
      notifications: window.__yomniVisualizationPreview.layoutNotifications ?? 0,
      errors: window.nativeErrors,
      height: innerHeight,
    }));
  await page.waitForTimeout(250);
  const settled = await snapshot();
  await page.waitForTimeout(500);
  assert.deepEqual(
    await snapshot(),
    settled,
    "Idle layout must stop changing, including native error events before filtering",
  );
  assert.equal(settled.notifications, 0);
  assert.deepEqual(settled.errors, []);

  const globals = {
    theme: runtime.visualizationTheme("light"),
    locale: "en",
    displayMode: "inline",
    hostContext: { width: 728, height: settled.height },
  };
  const send = (value) =>
    page
      .locator("iframe")
      .evaluate(
        (node, value) =>
          node.contentWindow.postMessage(
            { channel: "layout", type: "globals", value },
            "*",
          ),
        value,
      );
  await send(globals);
  await page.waitForTimeout(100);
  const first = await frame.locator("body").evaluate(() => ({
    mutations: window.styleChanges,
    events: window.events.length,
  }));
  for (let i = 0; i < 10; i++) await send(globals);
  await page.waitForTimeout(100);
  assert.deepEqual(
    await frame.locator("body").evaluate(() => ({
      mutations: window.styleChanges,
      events: window.events.length,
    })),
    first,
  );
  await send({
    ...globals,
    hostContext: { ...globals.hostContext, height: settled.height + 1 },
  });
  await expect
    .poll(() => frame.locator("body").evaluate(() => window.events.at(-1)))
    .toEqual(["hostContext"]);
  await frame.locator("body").evaluate(async () => {
    const target = document.querySelector("#chart");
    window.cancelledCalls = 0;
    const observer = new ResizeObserver(() => window.cancelledCalls++);
    observer.observe(target);
    observer.disconnect();
    const other = new ResizeObserver(() => window.cancelledCalls++);
    other.observe(target);
    other.unobserve(target);
  });
  await page.waitForTimeout(100);
  assert.equal(
    await frame.locator("body").evaluate(() => window.cancelledCalls),
    0,
  );
  await frame
    .locator("body")
    .evaluate(() =>
      window.openai.setWidgetState({ modelContent: { value: 1 } }),
    );
  await send({ widgetState: null });
  await expect
    .poll(() => frame.locator("body").evaluate(() => window.openai.widgetState))
    .toBeNull();

  await frame.locator("body").evaluate(() => {
    window.dispatchEvent(
      new ErrorEvent("error", {
        message:
          "ResizeObserver loop completed with undelivered notifications.",
      }),
    );
    window.dispatchEvent(
      new ErrorEvent("error", {
        message:
          "ResizeObserver loop completed with undelivered notifications.",
        error: new Error("real-script-error"),
      }),
    );
    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: new Error("real-rejection"),
      }),
    );
  });
  const feedback = await frame
    .locator("body")
    .evaluate(() => window.__yomniVisualizationPreview);
  assert.equal(feedback.layoutNotifications, 1);
  assert.equal(feedback.errors.length, 2);
  assert.match(feedback.errors[1], /real-rejection/);
  console.log(
    "Layout settles without native resize-loop events; unchanged globals are inert; observer cancellation and real error diagnostics remain intact.",
  );
} finally {
  await browser.close();
}
