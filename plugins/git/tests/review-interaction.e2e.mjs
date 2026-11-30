import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { readFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
const host = fileURLToPath(new URL("../../../apps/desktop", import.meta.url));
const require = createRequire(resolve(host, "package.json"));
const { chromium, expect } = require("@playwright/test");
const { build } = require("esbuild");
const source = await readFile(
  process.env.YOMNI_TEST_REVIEW_DIRECTORY
    ? resolve(process.env.YOMNI_TEST_REVIEW_DIRECTORY, "dist/ui/host.js")
    : new URL("../dist/ui/host.js", import.meta.url),
  "utf8",
);
const bundle = await build({
  absWorkingDir: host,
  alias: {
    react: dirname(require.resolve("react/package.json")),
    "react-dom": dirname(require.resolve("react-dom/package.json")),
  },
  stdin: {
    resolveDir: host,
    contents: `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import * as ReactDom from "react-dom";
    import {UiProvider} from "@yomni/ui";
    import * as UiRuntime from "@yomni/ui-runtime";
    import "@yomni/ui/styles.css";
    import {configurePluginModules, loadPluginComponent} from "@yomni/ui/plugin-module";
    configurePluginModules({reactDom:ReactDom,uiRuntime:UiRuntime});
    const Component=await fetch("/plugin.js").then(r=>r.text()).then(source=>loadPluginComponent(source));
    const root=createRoot(document.getElementById("app"));
    const colors={page:"#fff",card:"#f8f9fb",control:"#f0f3f7",ink:"#242831",muted:"#747b87",line:"#e3e6eb",soft:"#f0f3f7"};
    const files=["src/one.ts","src/two.ts","src/three.ts"].map((path,i)=>({path,status:"added",added:512,removed:0,before:"",after:Array.from({length:512},(_,n)=>"const file"+i+"line"+n+" = "+n+";").join("\\n")}));
    const result=(args={})=>({mode:"turn",runId:args.runId??"turn",scope:args.scope??{kind:"turn"},files,overview:files,selected:files.find(f=>f.path===args.path)??files[0],added:1536,removed:0,git:{commits:[{ref:"commit",label:"Initial"}],branches:[{ref:"main",label:"main"}],currentBranch:"main"}});
    window.calls=[];window.opens=0;window.tab=false;window.active=true;window.commandReady=true;window.theme="light";
    const scopes=["a","b"];
    const views=Object.fromEntries(scopes.map(scope=>[scope,{title:"",children:[],data:{reviewScope:scope,runId:"turn",files,added:1536,removed:0}}]));
    const panelView={title:"",children:[],data:{...result(),reviewScope:"a"}};
    const apis=Object.fromEntries(scopes.map(scope=>[scope,{command:{onChanged:()=>()=>{},isAvailable:async()=>{if(!window.commandReady)throw Error("Host panel inactive");return true},execute:async(id,args)=>{
      window.calls.push({scope,id,args});
      if(id==="yomni.files.open"){window.active=false;window.render();return {opened:true}}
      if(id.endsWith(".preview")){await new Promise(r=>setTimeout(r,300));return {preview:true,selected:files.find(f=>f.path===args.path)}}
      if(id.endsWith(".open")){window.opens++;await new Promise(r=>setTimeout(r,150));window.tab=true;window.active=true;window.render();return {opened:true}}
      if(id.endsWith(".load")){if(!window.commandReady)throw Error("Host panel inactive");await new Promise(r=>setTimeout(r,args.path===files[0].path?180:30));return result(args)}
    }},toast:{show:async()=>{}},workspace:{restored:{version:1,data:{scope:{kind:"unstaged"},path:"src/one.ts",runId:"old",scroll:1000,closed:{"src/two.ts":true}}},updateMetadata:()=>{},saveState:()=>{}}}]));
    function Mount({scope,panel=false}){
      React.useEffect(()=>{if(panel)window.commandReady=window.active},[panel,window.active]);
      const [shadow,setShadow]=React.useState(null);
      const theme={mode:window.theme,accent:"#7864c4",colors:window.theme==="dark"?{...colors,page:"#18181b",card:"#222225",ink:"#e4e4e7",line:"#343438",soft:"#2a2a30"}:colors};
      return React.createElement("div",{ref:React.useCallback(el=>{if(el)setShadow(el.shadowRoot??el.attachShadow({mode:"open"}))},[]),style:{height:panel?"640px":"auto"}},shadow&&createPortal(React.createElement(Component,{api:apis[scope],active:panel?window.active:true,snapshot:{locale:"zh-CN",slot:panel?"panel":"message",theme,view:panel?panelView:views[scope]}}),shadow));
    }
    import {createPortal} from "react-dom";
    window.render=()=>root.render(React.createElement(React.StrictMode,null,React.createElement(UiProvider,{theme:window.theme,density:"compact"},
      React.createElement("div",{id:"cards"},scopes.map(scope=>React.createElement("div",{key:scope,id:"card-"+scope},React.createElement(Mount,{scope})))),
      window.tab&&React.createElement("div",{id:"panel",style:{display:window.active?"block":"none",position:"absolute",left:720,top:10,width:700}},React.createElement(Mount,{scope:"a",panel:true})) )));
    window.render();window.ready=true;
  `,
  },
  bundle: true,
  format: "esm",
  outfile: "harness.js",
  write: false,
  loader: {
    ".css": "css",
    ".woff": "dataurl",
    ".woff2": "dataurl",
    ".ttf": "dataurl",
    ".svg": "dataurl",
  },
  define: { "process.env.NODE_ENV": '"development"' },
});
const server = createServer((req, res) => {
  res.setHeader(
    "Content-Type",
    req.url === "/"
      ? "text/html"
      : req.url.endsWith("css")
        ? "text/css"
        : "text/javascript",
  );
  res.end(
    req.url === "/"
      ? '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/harness.css"><style>body{margin:12px}#cards{width:670px}#card-b{margin-top:60px}</style><div id="app"></div><script type="module" src="/harness.js"></script>'
      : req.url === "/plugin.js"
        ? source
        : bundle.outputFiles.find((f) =>
            f.path.endsWith(req.url.endsWith("css") ? ".css" : ".js"),
          ).contents,
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page
    .waitForFunction(() => window.ready, null, { timeout: 10_000 })
    .catch((error) => {
      if (errors.length) throw new Error(errors.join("\n"), { cause: error });
      throw error;
    });
  const row = page.locator("#card-a .turn-changes-file"),
    popup = page.locator("#card-a .turn-changes-preview-popover");
  await row.first().hover();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("file0line0");
  await page.waitForTimeout(800);
  await expect(popup).toContainText("file0line0");
  await popup.hover();
  await expect(popup).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await row.nth(1).click();
  await expect(row.nth(1)).toBeEnabled();
  await expect(row.nth(1)).not.toHaveCSS("opacity", "0.6");
  const panel = page.locator("#panel");
  await expect(panel.locator(".review-app")).toBeVisible();
  await panel.evaluate((element) => {
    element.style.width = "270px";
  });
  const toolbar = panel.locator(".review-toolbar");
  await expect
    .poll(() =>
      toolbar.evaluate((element) => {
        const toolbar = element.getBoundingClientRect();
        const heading = element
          .querySelector(".review-heading")
          .getBoundingClientRect();
        const actions = element
          .querySelector(".review-tools")
          .getBoundingClientRect();
        return (
          actions.top >= heading.bottom &&
          actions.right <= toolbar.right &&
          heading.right <= toolbar.right
        );
      }),
    )
    .toBe(true);
  const scope = toolbar.getByRole("button", { name: "审查范围", exact: true });
  await scope.press("Enter");
  await expect(scope).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(scope).toBeFocused();
  await panel.evaluate((element) => {
    element.style.width = "700px";
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.filter((c) => c.id.endsWith(".load")).at(-1)?.args.path,
      ),
    )
    .toBe("src/two.ts");
  const section = panel.locator(
    '.review-retained:not([inert]) .review-section[data-file="src/two.ts"]',
  );
  await expect(section.locator(".review-diff")).toBeVisible();
  await expect
    .poll(() =>
      section.evaluate((el) =>
        Math.abs(
          el.getBoundingClientRect().top -
            el.closest(".review-main").getBoundingClientRect().top,
        ),
      ),
    )
    .toBeLessThan(12);
  await expect(section.locator(".review-diff")).toContainText("file1line0");
  await row.first().hover();
  await page.waitForTimeout(500);
  await expect(popup).toHaveCount(0);
  await row.first().click();
  await row.nth(2).click();
  await expect
    .poll(() =>
      panel
        .locator(
          '.review-retained:not([inert]) .review-section[data-file="src/three.ts"]',
        )
        .evaluate((el) =>
          Math.abs(
            el.getBoundingClientRect().top -
              el.closest(".review-main").getBoundingClientRect().top,
          ),
        ),
    )
    .toBeLessThan(12);
  await expect(
    panel.locator(
      '.review-retained:not([inert]) .review-section[data-file="src/three.ts"] .review-diff',
    ),
  ).toContainText("file2line0");
  await panel.locator(".review-retained:not([inert]) .review-main").hover();
  await page.mouse.wheel(0, 300);
  await expect
    .poll(() =>
      panel
        .locator(
          '.review-retained:not([inert]) .review-section[data-file="src/three.ts"]',
        )
        .evaluate(
          (el) =>
            el.getBoundingClientRect().top -
            el.closest(".review-main").getBoundingClientRect().top,
        ),
    )
    .toBeLessThan(-100);
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => window.opens)).toBe(1);
  await expect(panel).toHaveCount(1);
  const scopeMenu = page.getByRole("menu", { name: "审查范围", exact: true });
  await panel.getByRole("button", { name: "审查范围", exact: true }).click();
  await expect(
    scopeMenu.getByRole("menuitem", { name: "未提交", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const main = panel.locator(".review-retained:not([inert]) .review-main");
  const scroll = await main.evaluate((el) => el.scrollTop);
  await panel.getByRole("button", { name: "审查范围", exact: true }).click();
  await scopeMenu
    .getByRole("menuitem", { name: "未提交", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.filter((c) => c.id.endsWith(".load")).at(-1)?.args.scope
            .kind,
      ),
    )
    .toBe("uncommitted");
  await page.waitForTimeout(150);
  await panel.getByRole("button", { name: "审查范围", exact: true }).click();
  await scopeMenu
    .getByRole("menuitem", { name: "最近一轮", exact: true })
    .click();
  await page.waitForTimeout(250);
  await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(scroll);
  const third = panel.locator(
    '.review-retained:not([inert]) .review-section[data-file="src/three.ts"]',
  );
  await third.getByRole("button", { name: "打开文件", exact: true }).click();
  await expect(panel).toBeHidden();
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    window.active = true;
    window.render();
  });
  await expect(
    third.getByRole("button", { name: "打开文件", exact: true }),
  ).toBeVisible();
  await expect(third.locator(".review-diff")).toContainText("file2line");
  await expect(third.locator(".review-diff")).toBeInViewport();
  await page.locator("#card-b .turn-changes-file").first().hover();
  await expect(page.locator("#card-b .review-hover-preview")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.active = false;
    window.render();
  });
  await row.nth(1).click();
  await expect.poll(() => page.evaluate(() => window.opens)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.active)).toBe(true);
  await expect(panel).toHaveCount(1);
  await page.evaluate(() => {
    window.theme = "dark";
    window.render();
  });
  await expect(panel.locator(".review-app")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await page.evaluate(() => {
    window.tab = false;
    window.render();
  });
  await expect(panel).toHaveCount(0);
  await page.mouse.move(0, 0);
  await row.first().hover();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("file0line0");
  await mkdir("artifacts/review-interaction", { recursive: true });
  await page.screenshot({ path: "artifacts/review-interaction/dark.png" });
  expect(errors).toEqual([]);
  console.log(
    "PASS: real plugin, StrictMode, full diff, delayed preview, open/reuse, latest navigation, restore priority, expanded/scrolled file, session isolation, hidden activation, close/preview, theme and scope menu",
  );
} finally {
  await browser?.close();
  await new Promise((r) => server.close(r));
}
