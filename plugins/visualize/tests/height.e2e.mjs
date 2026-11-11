import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const built = await build({
  entryPoints: [fileURLToPath(new URL("../src/runtime.ts", import.meta.url))],
  bundle: true, platform: "node", format: "esm", write: false,
  loader: { ".css": "text", ".html": "text" },
});
const runtime = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString("base64")}`);
const browser = await chromium.launch({
  headless: true,
  ...((process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER) ? { executablePath: (process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER) } : process.platform === "win32" ? { channel: "msedge" } : {}),
});
try {
  const page = await browser.newPage();
  await page.setContent(`<iframe id="visual" sandbox="allow-scripts allow-forms" style="width:728px;height:320px;border:0"></iframe>
    <script>window.addEventListener('message', event => {
      if (event.data.channel === 'height-probe' && event.data.type === 'height') {
        window.measured = event.data.value;
        if (!window.expanded) document.querySelector('iframe').style.height = event.data.value + 'px';
      }
    });</script>`);
  const fragment = `<style>html>body { margin: 12px 8px 20px } #content { height: 700px; position: relative } #overflow { position: absolute; top: 680px; height: 90px }</style><div id="content"><div id="overflow">Content</div></div>`;
  await page.locator("#visual").evaluate((element, html) => { element.srcdoc = html; }, runtime.visualizationDocument(fragment, "height-probe"));
  const frame = page.frameLocator("#visual");
  const checkFits = async () => {
    await expect.poll(() => frame.locator("body").evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight)).toBeLessThanOrEqual(0);
  };
  await expect.poll(() => page.evaluate(() => window.measured)).toBeGreaterThanOrEqual(782);
  await checkFits();
  for (const appearance of ["dark", "light"]) {
    await page.locator("#visual").evaluate((element, theme) => element.contentWindow.postMessage({ channel: "height-probe", type: "globals", value: { theme } }, "*"), runtime.visualizationTheme(appearance));
    await expect(frame.locator("html")).toHaveAttribute("data-theme", appearance);
    await checkFits();
  }
  await frame.locator("#overflow").evaluate(element => { element.style.top = "900px"; });
  await expect.poll(() => page.evaluate(() => window.measured)).toBeGreaterThanOrEqual(1002);
  await checkFits();
  await frame.locator("#overflow").evaluate(element => { element.style.top = "200px"; });
  await expect.poll(() => page.evaluate(() => window.measured)).toBeLessThan(800);
  await checkFits();
  await page.evaluate(() => { window.expanded = true; document.querySelector("iframe").style.height = "500px"; });
  await frame.locator("#content").evaluate(element => { element.style.height = "950px"; });
  await expect.poll(() => page.evaluate(() => window.measured)).toBeGreaterThanOrEqual(982);
  await page.evaluate(() => { window.expanded = false; document.querySelector("iframe").style.height = window.measured + "px"; });
  await checkFits();
  assert.ok(await page.evaluate(() => window.measured) >= 982);
} finally {
  await browser.close();
}
