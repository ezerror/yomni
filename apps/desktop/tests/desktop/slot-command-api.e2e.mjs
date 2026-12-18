import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { resolve } from "node:path";

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import React from "react";
      import {createRoot} from "react-dom/client";
      import {useSlots} from "./../../packages/plugin-sdk/src/slot-react";
      const root=createRoot(document.getElementById("root"));
      const item={handle:"item",content:{props:{}}};
      const snapshot={context:{},mode:"ui",contributions:[item],diagnostics:[]};
      window.calls=[];window.disposed=0;
      let onDispose;
      function Widget({api}) {
        window.api=api;
        return React.createElement("button",{onClick:()=>api.command.execute("example.inspect",{path:"a.txt"})},"Inspect");
      }
      const mount={
        snapshot:async()=>snapshot,
        subscribe:listener=>{listener(snapshot);return ()=>{window.unsubscribed=true}},
        loadComponent:async()=>Widget,
        services:()=>({}),slots:()=>({}),
        onDispose:listener=>{onDispose=listener;return ()=>{}},
        invoke:async(item,input)=>{window.calls.push({handle:item.handle,...input});return "ok"},
        dispose:async()=>{window.disposed++;onDispose?.()}
      };
      const api={slots:{mount:async()=>mount}};
      function App(){return useSlots({api,slot:"example.inspect",context:{}}).render()}
      root.render(React.createElement(App));window.unmount=()=>root.unmount();
    `,
  },
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
});
const server = createServer((req, res) => {
  res.setHeader(
    "Content-Type",
    req.url === "/" ? "text/html" : "text/javascript",
  );
  res.end(
    req.url === "/"
      ? '<div id="root"></div><script type="module" src="/app.js"></script>'
      : bundle.outputFiles[0].contents,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  expect(
    await page.evaluate(() => ({
      legacy: "commands" in window.api,
      calls: window.calls,
    })),
  ).toEqual({
    legacy: false,
    calls: [
      { handle: "item", command: "example.inspect", input: { path: "a.txt" } },
    ],
  });
  expect(await page.evaluate(() => window.api.signal.aborted)).toBe(false);
  await page.evaluate(() => window.unmount());
  await expect
    .poll(() =>
      page.evaluate(() => ({
        aborted: window.api.signal.aborted,
        disposed: window.disposed,
        unsubscribed: window.unsubscribed,
      })),
    )
    .toEqual({ aborted: true, disposed: 1, unsubscribed: true });
  expect(errors).toEqual([]);
  console.log(
    "SDK slot command passed: sole command API, bound dispatch, unmount cancellation and subscription cleanup.",
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
