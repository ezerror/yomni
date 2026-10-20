import { createRequire } from "node:module";
import { createServer } from "node:http";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const root = resolve(import.meta.dirname, "..");
const require = createRequire(resolve(root, "package.json"));
const { build } = require("esbuild");
const { chromium } = createRequire(
  resolve(root, "../../modera/modera-app/package.json"),
)("playwright");
const result = await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {FileEditor} from './ui/editor/FileEditor';const root=createRoot(document.getElementById('root'));const value=Array.from({length:400},(_,i)=>'Line '+(i+1)+' content').join('\\n'); window.show=(line,dark=false,readOnly=false)=>root.render(<FileEditor file={{path:'test.txt',version:'1'}} value={value} onChange={()=>{}} dark={dark} readOnly={readOnly} location={{line,navigationId:crypto.randomUUID()}}/>);`,
    resolveDir: root,
    loader: "tsx",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  plugins: [
    {
      name: "runtime-aliases",
      setup(build) {
        build.onResolve({ filter: /^shiki$/ }, () => ({
          path: resolve(root, "ui/editor/shiki-runtime.ts"),
        }));
        build.onResolve({ filter: /^@pierre\/theming\/themes$/ }, () => ({
          path: resolve(root, "ui/editor/review-themes.ts"),
        }));
      },
    },
  ],
  define: { "process.env.NODE_ENV": '"production"' },
  outdir: "out",
});
const server = createServer((req, res) => {
  const js = req.url === "/app.js";
  res.setHeader("Content-Type", js ? "text/javascript" : "text/html");
  res.end(
    js
      ? result.outputFiles.find((f) => f.path.endsWith(".js")).contents
      : `<style>.editor-host{height:400px;overflow:auto}body{margin:0}</style><div id="root"></div><script type="module" src="/app.js"></script>`,
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => !!window.show);
  for (const [line, dark] of [
    [150, false],
    [300, true],
    [20, false],
    [20, true],
  ]) {
    await page.evaluate(
      ([line, dark]) => window.show(line, dark),
      [line, dark],
    );
    await page.waitForFunction((line) => {
      const host = document.querySelector(".editor-host");
      const row = document
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector(`[data-line="${line}"]`);
      if (!host || !row) return false;
      const a = host.getBoundingClientRect(),
        b = row.getBoundingClientRect();
      return b.top >= a.top && b.bottom <= a.bottom;
    }, line);
  }
  assert.deepEqual(errors, []);
  console.log("Continuous file line navigation and theme switches passed.");
} finally {
  await browser?.close();
  await new Promise((r) => server.close(r));
}
