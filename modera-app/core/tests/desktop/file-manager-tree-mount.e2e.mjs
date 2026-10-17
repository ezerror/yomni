import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { bundledPluginPath } from "./bundled-plugins.mjs";

const source = await readFile(
  process.env.PAL_TEST_FILE_MANAGER_MODULE ??
    bundledPluginPath("file-manager", "dist/ui/host.js"),
  "utf8",
);
assert.ok(
  Buffer.byteLength(source) <= 4 * 1024 * 1024,
  "Packaged file manager renderer must fit the real host asset limit",
);
const harness = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
  import * as React from "react";
  import {createRoot} from "react-dom/client";
  import {loadTrustedComponent} from "./core/apps/desktop/src/renderer/src/features/plugin-ui/trusted-renderer-module";
  const Panel=await loadTrustedComponent(await(await fetch('/panel.js')).text());
  window.calls=[];window.slotCalls=[];window.errors=[];window.confirm=false;
  class Boundary extends React.Component {
    state={failed:false};static getDerivedStateFromError(){return {failed:true};}
    componentDidCatch(error){window.errors.push(String(error));}
    render(){return this.state.failed?'Mount failed':this.props.children;}
  }
  const root=createRoot(document.getElementById('panel').attachShadow({mode:'open'}));
  const entry=(path,kind='file')=>({path,name:path.split('/').at(-1),kind});
  const api={
    dialog:{confirm:async()=>window.confirm,prompt:async()=>null},
    toast:{show:async()=>({close:async()=>{}})},
    slots:{mount:async(input)=>{window.slotCalls.push(input);return {
      snapshot:async()=>({context:input.context,contributions:[]}),subscribe:()=>()=>{},
      update:async(next)=>({context:next.context,contributions:[]}),dispose:async()=>{}
    };}},
    commands:{execute:async(id,input)=>{
      window.calls.push({id,input});
      if(id.endsWith('.list'))return {result:{type:'listing',path:input.path,entries:input.path==='src'?[entry('src/child.js')]:[entry('src','directory'),entry('root.txt')]}};
      if(id.endsWith('.read'))return {result:{type:'file',path:input.path,content:'content: '+input.path,version:'1',size:10}};
      return {};
    }}
  };
  const snapshot={locale:'zh-CN',theme:{mode:'light'},view:{data:{rootName:'Project',rootEntries:[entry('src','directory'),entry('root.txt')]}}};
  window.mountPanel=(active=true)=>root.render(React.createElement(Boundary,{},React.createElement(Panel,{snapshot,api,active})));
  window.mountPanel();window.ready=true;
`,
  },
  alias: {
    react: resolve("node_modules/react"),
    "react-dom": resolve("node_modules/react-dom"),
  },
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/" ? "text/html; charset=utf-8" : "text/javascript",
  );
  response.end(
    request.url === "/"
      ? '<div id="panel" style="height:700px"></div><script type="module" src="/harness.js"></script>'
      : request.url === "/panel.js"
        ? source
        : harness.outputFiles[0].contents,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PAL_TEST_BROWSER
      ? { executablePath: process.env.PAL_TEST_BROWSER }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.ready);
  const tree = page.locator("file-tree-container");
  await expect(tree).toBeVisible();
  const directory = tree.getByRole("treeitem", { name: "src", exact: true });
  await directory.click();
  const child = tree.getByRole("treeitem", { name: "child.js", exact: true });
  await expect(child).toBeVisible();
  await directory.click();
  await expect(child).toHaveCount(0);
  await directory.click();
  await expect(child).toBeVisible();
  assert.equal(
    await page.evaluate(
      () =>
        window.calls.filter(
          (call) => call.id.endsWith(".list") && call.input.path === "src",
        ).length,
    ),
    1,
  );
  await child.click();
  await expect(page.locator(".cm-content")).toHaveText("content: src/child.js");
  await child.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "重命名", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => window.slotCalls.at(-1)?.context.file.relativePath),
    )
    .toBe("src/child.js");
  await page.keyboard.press("Escape");
  await child.hover();
  await tree.locator('[data-type="context-menu-trigger"]').click();
  await expect(
    page.getByRole("menu", { name: "文件操作", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" modified");
  await tree.getByRole("treeitem", { name: "root.txt", exact: true }).click();
  await expect(page.locator(".cm-content")).toContainText(
    "src/child.js modified",
  );
  assert.equal(
    await page.evaluate(
      () =>
        window.calls.filter(
          (call) => call.id.endsWith(".read") && call.input.path === "root.txt",
        ).length,
    ),
    0,
  );
  await expect(child).toHaveAttribute("aria-selected", "true");
  await tree.getByRole("treeitem", { name: "root.txt", exact: true }).focus();
  await page.keyboard.press("ArrowUp");
  await expect(child).toBeFocused();
  await expect(tree.locator('[role="tree"]')).toHaveCSS(
    "scrollbar-width",
    "auto",
  );
  await mkdir("artifacts/desktop/file-manager-tree", { recursive: true });
  await page.screenshot({
    path: "artifacts/desktop/file-manager-tree/pierre.png",
  });
  await page.evaluate(() => window.mountPanel(false));
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => window.errors), []);
  console.log(
    "PASS: packaged file tree lazy loading, cached expansion, read, right-click/button menus, slot context, dirty guard and keyboard navigation",
  );
} finally {
  await browser?.close();
  server.close();
}
