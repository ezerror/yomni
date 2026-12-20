import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { bundledPluginPath } from "./bundled-plugins.mjs";

const source = await readFile(
  process.env.YOMNI_TEST_FILE_MANAGER_MODULE ??
    bundledPluginPath("file-manager", "dist/ui/host.js"),
  "utf8",
);
const harness = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
  import * as React from "react";
  import * as ReactDom from "react-dom";
  import {createRoot} from "react-dom/client";
  import {configurePluginModules, loadPluginComponent} from "@yomni/ui/plugin-module";
  configurePluginModules({ reactDom: ReactDom });
  const Panel=await loadPluginComponent(await(await fetch('/panel.js')).text());
  window.calls=[];window.slotCalls=[];window.errors=[];window.toasts=[];window.confirm=false;window.failSave=false;window.failMove=false;
  class Boundary extends React.Component {
    state={failed:false};static getDerivedStateFromError(){return {failed:true};}
    componentDidCatch(error){window.errors.push(String(error));console.error(error);}
    render(){return this.state.failed?'Mount failed':this.props.children;}
  }
  const root=createRoot(document.getElementById('panel').attachShadow({mode:'open'}));
  const entry=(path,kind='file')=>({path,name:path.split('/').at(-1),kind});
  const api={
    workspace:{updateMetadata:(value)=>{window.panelMetadata=value;},saveState:()=>{}},
    dialog:{confirm:async()=>window.confirm,prompt:async()=>null},
    toast:{show:async(input)=>{window.toasts.push(input);return {close:async()=>{}};}},
    slots:{mount:async(input)=>{window.slotCalls.push(input);return {
      snapshot:async()=>({context:input.context,contributions:[]}),subscribe:()=>()=>{},
      update:async(next)=>({context:next.context,contributions:[]}),dispose:async()=>{}
    };}},
    command:{isAvailable:async()=>false,onChanged:()=>()=>{},execute:async(id,input)=>{
      window.calls.push({id,input});
      // A quiet long-poll subscription; real live refresh is tested separately.
      if(id.endsWith('.watch')) return new Promise(()=>{});
      if(id.endsWith('.list'))return {result:{type:'listing',path:input.path,entries:input.path==='src'?[entry('src/child.js')]:[entry('src','directory'),entry('root.txt')]}};
      if(id.endsWith('.save')) {if(window.failSave) throw Error('File changed externally');return {result:{type:'changed',parent:'src',entries:[entry('src/child.js')],version:'2'}};}
      if(id.endsWith('.rename')) {if(window.failMove) throw Error('Move denied');return {};}
      if(id.endsWith('.git-status')) return {result:{type:'git-status',entries:[{path:'src/child.js',status:'modified'}]}};
      if(id.endsWith('.read'))return {result:{type:'file',path:input.path,content:'content: '+input.path,version:'1',size:10}};
      return {};
    }}
  };
  const snapshot={locale:'zh-CN',theme:{mode:'light'},view:{data:{rootName:'Project',rootEntries:[entry('src','directory'),entry('root.txt')]}}};
  const availableData=snapshot.view.data;
  window.mountPanel=async(active=true)=>{root.render(React.createElement(Boundary,{},React.createElement(Panel,{snapshot,api,active})));await new Promise(requestAnimationFrame);};
  window.showWorkspace=(status,locale='zh-CN')=>{
    snapshot.locale=locale;
    snapshot.view.data=status==='available'?availableData:status==='unselected'
      ?{rootName:'',workspaceRequired:true}
      :{rootName:'Project',rootEntries:[],rootError:'ENOENT: missing project'};
    return window.mountPanel();
  };
  window.resourceError=(error,active=true)=>{snapshot.view.data.resourceError=error;return window.mountPanel(active);};
  window.revealFile=(path)=>{
    snapshot.view.data.resourceFile={path,content:'content: '+path,version:'1',size:10};
    snapshot.view.data.resourceLocation={navigationId:'fixture-navigation'};
    return window.mountPanel();
  };
  window.theme=(mode)=>{snapshot.theme={mode};return window.mountPanel();};
  window.mountPanel();window.ready=true;
`,
  },
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
  bundle: true,
  loader: { ".css": "text" },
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
    ...((process.env.YOMNI_TEST_BROWSER)
      ? {
          executablePath:
            process.env.YOMNI_TEST_BROWSER,
        }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
  });
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error);
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.ready);
  await page.evaluate(() => window.showWorkspace("unselected", "en"));
  await expect(page.getByRole("status")).toHaveText(
    "Select a project in the conversation to browse its files.",
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await page.evaluate(() => window.showWorkspace("unreadable"));
  await expect(page.getByRole("alert")).toContainText("文件或文件夹已移动或删除。");
  await page.getByRole("button", { name: "重试", exact: true }).press("Enter");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("treeitem", { name: "root.txt", exact: true })).toBeVisible();
  await page.evaluate(() => window.showWorkspace("available"));
  await page.evaluate(() => window.resourceError("ENOENT: missing-first.txt"));
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.toasts.filter(
            (item) => item.text === "文件或文件夹已移动或删除。",
          ).length,
      ),
    )
    .toBe(1);
  await expect(page.locator(".file-open-error")).toHaveCount(0);
  await page.evaluate(() => window.theme("dark"));
  await expect(page.locator("main.shell")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await page.evaluate(() => window.theme("light"));
  await expect(page.locator("main.shell")).toHaveAttribute(
    "data-theme",
    "light",
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.toasts.filter(
            (item) => item.text === "文件或文件夹已移动或删除。",
          ).length,
      ),
    )
    .toBe(1);
  await page.evaluate(() => window.resourceError(undefined, false));
  await page.evaluate(() =>
    window.resourceError("ENOENT: stale-hidden.txt", false),
  );
  await page.evaluate(() => window.mountPanel(true));
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.toasts.filter(
            (item) => item.text === "文件或文件夹已移动或删除。",
          ).length,
      ),
    )
    .toBe(1);
  await page.evaluate(() => window.resourceError("ENOENT: missing-second.txt"));
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.toasts.filter(
            (item) => item.text === "文件或文件夹已移动或删除。",
          ).length,
      ),
    )
    .toBe(2);
  if (
    (process.env.YOMNI_TEST_RESOURCE_TOAST_ONLY ??
      process.env.YOMNI_TEST_RESOURCE_TOAST_ONLY) === "1"
  ) {
    await page.getByRole("treeitem", { name: "root.txt", exact: true }).click();
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toHaveText("content: root.txt");
    await expect(page.locator(".file-open-error")).toHaveCount(0);
    assert.equal(
      await page.evaluate(
        () =>
          window.toasts.filter(
            (item) => item.text === "文件或文件夹已移动或删除。",
          ).length,
      ),
      2,
    );
    await page.evaluate(() => window.revealFile("notes.md"));
    const pane = page.locator(".file-pane:not([inert])");
    await expect(pane.locator(".file-markdown-preview")).toHaveText(
      "content: notes.md",
    );
    await expect(pane.locator(".editor-host")).toHaveCount(0);
    const source = page.getByRole("button", { name: "查看源代码" });
    await source.click();
    await expect(focusedEditor).toHaveText("content: notes.md");
    await focusedEditor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" draft");
    await page.getByRole("button", { name: "预览文件" }).click();
    await expect(pane.locator(".file-markdown-preview")).toContainText("draft");
    await source.click();
    await expect(focusedEditor).toHaveText("content: notes.md draft");
    await focusedEditor.click();
    await page.keyboard.press("Control+z");
    await expect(focusedEditor).toHaveText("content: notes.md");
    await page.evaluate(() => window.mountPanel(false));
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => window.errors), []);
    console.log(
      "PASS: resource error toast once, light/dark rerender, hidden stale error and file switch in ShadowRoot",
    );
  } else {
    await page.getByRole("button", { name: "显示选项", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "合并单子目录", exact: true })
      .click();
    const tree = page.locator("file-tree-container");
    await expect(tree).toBeVisible();
    const directory = tree.getByRole("treeitem", { name: "src", exact: true });
    await directory.click();
    const child = tree.getByRole("treeitem", { name: "child.js", exact: true });
    await expect(child).toBeVisible();
    // Adding a cached directory deliberately schedules its initial live sync.
    // Measure collapse/reopen after that refresh, rather than counting it as
    // an expansion cache miss.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.calls.filter(
              (call) => call.id.endsWith(".list") && call.input.path === "src",
            ).length,
        ),
      )
      .toBeGreaterThanOrEqual(2);
    const initialDirectoryReads = await page.evaluate(
      () =>
        window.calls.filter(
          (call) => call.id.endsWith(".list") && call.input.path === "src",
        ).length,
    );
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
      initialDirectoryReads,
    );
    await child.click();
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toHaveText("content: src/child.js");
    assert.equal(
      await page.evaluate(
        () =>
          window.toasts.filter(
            (item) => item.text === "文件或文件夹已移动或删除。",
          ).length,
      ),
      2,
    );
    await expect(page.locator(".file-open-error")).toHaveCount(0);
    await page.evaluate(() => window.resourceError(undefined));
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
    await page
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox")
      .click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" modified");
    await tree.getByRole("treeitem", { name: "root.txt", exact: true }).click();
    await expect(page.getByRole("tab")).toHaveCount(2);
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toHaveText("content: root.txt");
    await page.getByRole("tab", { name: /child.js/ }).click();
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toContainText("src/child.js modified");
    const warmTimes = [];
    const editorBefore = await page
      .locator(".file-pane:not([inert]) .editor-host")
      .elementHandle();
    const readsBefore = await page.evaluate(
      () => window.calls.filter((c) => c.id.endsWith(".read")).length,
    );
    for (let i = 0; i < 12; i++) {
      const name = i % 2 === 0 ? /root.txt/ : /child.js/;
      warmTimes.push(
        await page.getByRole("tab", { name }).evaluate(async (el) => {
          const start = performance.now();
          const done = new Promise((resolve) => {
            const o = new MutationObserver(() => {
              if (el.getAttribute("aria-selected") === "true") {
                o.disconnect();
                resolve(performance.now() - start);
              }
            });
            o.observe(el, { attributes: true });
          });
          el.click();
          return done;
        }),
      );
    }
    assert.equal(
      await page.evaluate(
        () => window.calls.filter((c) => c.id.endsWith(".read")).length,
      ),
      readsBefore,
    );
    assert.equal(await editorBefore.evaluate((el) => el.isConnected), true);
    const toggleTree = page.getByRole("button", { name: "切换目录树" });
    const search = page.locator(".tree-titlebar input");
    const workspace = page.locator(".file-workbench > .workspace");
    await toggleTree.click();
    await expect(tree).toBeHidden();
    await page.locator("#panel").evaluate((element) => {
      element.style.width = "340px";
    });
    await expect(page.locator("main.shell")).toHaveClass(/\bcompact\b/);
    await expect
      .poll(async () => (await workspace.boundingBox())?.width)
      .toBe(340);
    await expect(tree).toBeHidden();
    await page.getByRole("button", { name: "查找文件" }).click();
    await expect(search).toBeFocused();
    assert.equal(
      await search.evaluate((input) => getComputedStyle(input.parentElement).boxShadow),
      "none",
    );
    await expect(tree).toBeVisible();
    await expect(workspace).toBeHidden();
    await search.press("Escape");
    await expect(toggleTree).toBeFocused();
    await expect(workspace).toBeVisible();
    await toggleTree.press("Enter");
    await tree.getByRole("treeitem", { name: "root.txt", exact: true }).click();
    await expect(tree).toBeHidden();
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toHaveText("content: root.txt");
    await page.getByRole("tab", { name: /child.js/ }).click();
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toContainText("src/child.js modified");
    assert.equal(await editorBefore.evaluate((el) => el.isConnected), true);
    assert.equal(
      await page.evaluate(
        () => window.calls.filter((c) => c.id.endsWith(".read")).length,
      ),
      readsBefore,
    );
    await page.locator("#panel").evaluate((element) => {
      element.style.width = "520px";
    });
    await expect(page.locator("main.shell")).not.toHaveClass(/\bcompact\b/);
    await expect(tree).toBeHidden();
    await toggleTree.click();
    await expect(tree).toBeVisible();
    await expect
      .poll(async () => (await workspace.boundingBox())?.width)
      .toBeGreaterThanOrEqual(300);
    await page.locator("#panel").evaluate((element) => {
      element.style.width = "";
    });
    console.log("Warm file tab event-to-DOM (ms):", JSON.stringify(warmTimes));
    await mkdir("artifacts/desktop/file-manager-tree", { recursive: true });
    await page.screenshot({
      path: "artifacts/desktop/file-manager-tree/multiple-tabs.png",
    });
    await (
      await import("node:fs/promises")
    ).writeFile(
      "artifacts/desktop/file-manager-tree/warm-performance.json",
      JSON.stringify({ fileCommitMs: warmTimes }),
    );
    // Closing a dirty tab is declined; switching does not discard or reread it.
    await page
      .getByRole("button", { name: "关闭 src/child.js", exact: true })
      .click();
    await expect(page.getByRole("tab")).toHaveCount(2);
    assert.equal(
      await page.evaluate(
        () =>
          window.calls.filter(
            (c) => c.id.endsWith(".read") && c.input.path === "src/child.js",
          ).length,
      ),
      1,
    );
    await expect(child).toHaveAttribute("aria-selected", "true");
    await page
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox")
      .focus();
    await page.keyboard.press("ControlOrMeta+s");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.calls.findLast((call) => call.id.endsWith(".save"))?.input,
        ),
      )
      .toEqual({
        path: "src/child.js",
        content: "content: src/child.js modified",
        version: "1",
      });
    await page
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox")
      .click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" draft");
    await page.evaluate(() => (window.failSave = true));
    await page.keyboard.press("ControlOrMeta+s");
    await expect
      .poll(() => page.evaluate(() => window.toasts.at(-1)?.text))
      .toBe("文件已被外部修改，本次未保存。你的修改已保留。");
    await expect(
      page.getByRole("region", {
        name: "文件已被外部修改，请先处理差异。",
        exact: true,
      }),
    ).toContainText("modified draft");
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toContainText("modified draft");
    await page.getByRole("button", { name: "显示选项", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "显示 Git 状态", exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.calls.some((call) => call.id.endsWith(".git-status")),
        ),
      )
      .toBe(true);

    await tree.getByRole("treeitem", { name: "root.txt", exact: true }).focus();
    await page.keyboard.press("ArrowUp");
    await expect(child).toBeFocused();
    await expect(tree.locator('[role="tree"]')).toHaveCSS(
      "scrollbar-width",
      "auto",
    );
    await page.evaluate(() => {
      window.confirm = true;
      window.failMove = true;
    });
    await tree.getByRole("treeitem", { name: "root.txt", exact: true }).click();
    await page.getByRole("button", { name: "显示选项", exact: true }).click();
    await page.getByRole("menuitem", { name: "多标签页", exact: true }).click();
    await expect(page.getByRole("tablist")).toHaveCount(0);
    await child.click();
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toHaveText("content: src/child.js");
    await child.focus();
    await page.keyboard.press("F2");
    await tree.locator("[data-item-rename-input]").fill("renamed.js");
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.calls.findLast((call) => call.id.endsWith(".rename"))?.input,
        ),
      )
      .toEqual({ path: "src/child.js", target: "src/renamed.js" });
    await expect(child).toBeVisible();
    await expect(
      tree.getByRole("treeitem", { name: "renamed.js", exact: true }),
    ).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.toasts.at(-1)?.level))
      .toBe("error");
    await tree.getByRole("treeitem", { name: "root.txt", exact: true }).click();
    await expect(
      page.locator(".file-pane:not([inert]) .editor-host").getByRole("textbox"),
    ).toHaveText("content: root.txt");
    await tree
      .getByRole("treeitem", { name: "root.txt", exact: true })
      .dragTo(directory);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.calls.findLast((call) => call.id.endsWith(".rename"))?.input,
        ),
      )
      .toEqual({ path: "root.txt", target: "src/root.txt" });
    await expect(
      tree.getByRole("treeitem", { name: "root.txt", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "显示选项", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "合并单子目录", exact: true })
      .click();
    await expect(child).toBeVisible();
    assert.equal(
      await page.evaluate(() => window.panelMetadata.title),
      undefined,
    );
    await page.evaluate(() => window.revealFile("src/child.js"));
    const focusedEditor = page
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox");
    await expect(focusedEditor).toContainText("src/child.js");
    await tree.getByRole("treeitem", { name: "root.txt", exact: true }).click();
    await expect(focusedEditor).toHaveText("content: root.txt");
    assert.equal(
      await page.evaluate(() => window.panelMetadata.title),
      "child.js",
    );
    await mkdir("artifacts/desktop/file-manager-tree", { recursive: true });
    await page.screenshot({
      path: "artifacts/desktop/file-manager-tree/pierre.png",
    });
    await page.evaluate(() => window.mountPanel(false));
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => window.errors), []);
    console.log(
      "PASS: packaged file tree, responsive editor width, cached expansion, menus, dirty drafts and keyboard navigation",
    );
  }
} finally {
  await browser?.close();
  server.close();
}
