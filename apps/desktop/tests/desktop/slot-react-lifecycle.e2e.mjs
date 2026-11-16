import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";

const compiled = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
    import * as React from "react";
    import { createRoot } from "react-dom/client";
    import { useSlots } from "../../packages/plugin-sdk/src/slot-react";
    window.signals = [];
    let sequence = 0;
    const item = { id:"example.view",handle:"component",owner:"example",content:{props:{}} };
    const snapshot = {revision:1,mode:"ui",context:{},contributions:[item],diagnostics:[]};
    function Child({api}) {
      window.signals.push(api.signal);
      return <output data-aborted={String(api.signal.aborted)}>mounted</output>;
    }
    const api = { slots: { async mount() {
      const listeners = new Set();
      return { id:String(++sequence),
        onDispose(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
        subscribe(fn){fn(snapshot);return ()=>{}},
        snapshot:async()=>snapshot,update:async()=>snapshot,
        loadComponent:async()=>Child,services:()=>({}),slots:()=>({}),invoke:async()=>{},
        async dispose(){for(const fn of listeners)fn();listeners.clear()}
      };
    } } };
    function App(){ const slots=useSlots({api,slot:"example.body",context:{}});return <>{slots.render()}</> }
    const root = createRoot(document.getElementById("root"));
    root.render(<React.StrictMode><App/></React.StrictMode>);
    window.unmount = () => root.unmount();
  `,
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
});
const server = createServer((_request, response) =>
  response.end(
    `<div id="root"></div><script>${compiled.outputFiles[0].text}</script>`,
  ),
);
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({
  channel:
    (process.env.YOMNI_E2E_BROWSER_CHANNEL ??
      process.env.YOMNI_E2E_BROWSER_CHANNEL) ||
    "chrome",
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(page.locator("output")).toHaveAttribute("data-aborted", "false");
  expect(
    await page.evaluate(() =>
      window.signals.every((signal) => !signal.aborted),
    ),
  ).toBe(true);
  await page.evaluate(() => window.unmount());
  expect(
    await page.evaluate(
      () =>
        window.signals.length > 0 &&
        window.signals.every((signal) => signal.aborted),
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
  console.log(
    "Slot components retain live signals through StrictMode and release on unmount.",
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
